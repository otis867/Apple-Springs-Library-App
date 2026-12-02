import { loadCoverReader, readPhotoText, readIsbnText } from './coverReader.js';

// Load the models first and say whether that worked: the library uses the older reader if this helper can't run here.
loadCoverReader().then(() => process.send!({ ready: true }), (e: any) => process.send!({ fatal: String(e?.message ?? e).slice(0, 300) }));
process.on('message', async (m: { id: number; image: Buffer | Uint8Array; mode?: 'isbn' }) => {
  try { const lines = await (m.mode === 'isbn' ? readIsbnText : readPhotoText)(Buffer.from(m.image)); process.send!({ id: m.id, lines }); }
  catch (e: any) { process.send!({ id: m.id, error: String(e?.message ?? e).slice(0, 300) }); }
});
process.on('disconnect', () => process.exit(0));
