/**
 * Runs the photo text reader in a helper process (coverReaderChild). If the helper crashes, hangs or can't start on
 * this computer, the call fails (callers fall back to the older reader) and a fresh helper is started next time. A
 * helper that can't load its models at all marks the reader unavailable until the library restarts, so later photos
 * go straight to the older reader instead of waiting.
 */
import path from 'path';
import { fork, type ChildProcess } from 'child_process';
import { fileURLToPath } from 'url';
import type { TextLine } from './coverReader.js';

const here = fileURLToPath(import.meta.url);
const CHILD = path.join(path.dirname(here), `coverReaderChild${path.extname(here)}`);   // .js when built, .ts in development
const START_TIMEOUT = 30_000;
type Helper = { proc: ChildProcess; ready: Promise<void> };
let helper: Helper | null = null, nextId = 1, idle: NodeJS.Timeout | null = null, failures = 0, unavailable = false;
const pending = new Map<number, { ok: (l: TextLine[]) => void; bad: (e: Error) => void }>();

function start(): Helper {
  const proc = fork(CHILD, [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: process.execArgv });
  proc.stderr?.on('data', () => {});
  proc.on('error', () => {});
  const ready = new Promise<void>((ok, bad) => {
    const timer = setTimeout(() => bad(new Error('the photo reader did not start')), START_TIMEOUT);
    timer.unref();
    proc.on('message', (m: { ready?: boolean; fatal?: string; id?: number; lines?: TextLine[]; error?: string }) => {
      if (m.ready) { clearTimeout(timer); ok(); return; }
      if (m.fatal) { clearTimeout(timer); bad(new Error(m.fatal)); return; }
      const p = pending.get(m.id!); if (!p) return;
      pending.delete(m.id!);
      if (m.lines) p.ok(m.lines); else p.bad(new Error(m.error ?? 'reader error'));
    });
    proc.on('exit', () => { clearTimeout(timer); bad(new Error('the photo reader stopped')); });
  });
  ready.catch(() => {
    unavailable = true;
    console.error(JSON.stringify({ level: 'warn', at: new Date().toISOString(), msg: 'Photo reader could not start on this computer; using the older reader' }));
    proc.kill();
  });
  proc.on('exit', () => {
    if (helper?.proc === proc) helper = null;
    for (const p of pending.values()) p.bad(new Error('the photo reader stopped'));
    pending.clear();
  });
  return { proc, ready };
}

/** Text lines in a photo, read by the helper process. Rejects (never crashes the library) if the reader fails. */
/** mode 'isbn': look for the printed ISBN (around the barcodes first) instead of reading a cover. */
export async function readPhotoTextIsolated(image: Buffer, timeoutMs = 30_000, mode?: 'isbn'): Promise<TextLine[]> {
  if (unavailable || failures >= 3) throw new Error('the photo reader is not available on this computer');
  if (!helper) helper = start();
  const h = helper;
  if (idle) clearTimeout(idle);
  idle = setTimeout(stopPhotoReader, 5 * 60_000); idle.unref();
  await h.ready;
  const id = nextId++;
  try {
    const lines = await new Promise<TextLine[]>((ok, bad) => {
      const timer = setTimeout(() => { pending.delete(id); h.proc.kill(); bad(new Error('the photo reader took too long')); }, timeoutMs);
      timer.unref();
      pending.set(id, { ok: (l) => { clearTimeout(timer); ok(l); }, bad: (e) => { clearTimeout(timer); bad(e); } });
      h.proc.send({ id, image, mode });
    });
    failures = 0;
    return lines;
  } catch (e) { failures++; throw e; }
}

export async function stopPhotoReader() {
  if (idle) clearTimeout(idle);
  const h = helper; helper = null;
  if (h && h.proc.exitCode === null) { h.proc.kill(); await new Promise(r => { h.proc.once('exit', r); setTimeout(r, 2000).unref(); }); }
}
