declare module 'multicast-dns' {
  import type { EventEmitter } from 'events';
  interface Answer { name: string; type: string; ttl?: number; data: unknown; flush?: boolean; class?: string }
  interface Mdns extends EventEmitter {
    respond(packet: { answers: Answer[]; additionals?: Answer[] }, rinfo?: unknown, cb?: (err?: Error) => void): void;
    query(q: unknown, cb?: (err?: Error) => void): void;
    destroy(cb?: () => void): void;
  }
  export default function multicastDns(opts?: Record<string, unknown>): Mdns;
}
