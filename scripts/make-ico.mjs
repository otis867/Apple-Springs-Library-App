// Build a Windows .ico from the PNG icon sizes (PNG-in-ICO, supported since Windows Vista).
import fs from 'fs';
const [out, ...pngs] = process.argv.slice(2);
const imgs = pngs.map(f => { const b = fs.readFileSync(f); return { b, w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; });
const header = Buffer.alloc(6); header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(imgs.length, 4);
let offset = 6 + 16 * imgs.length;
const dir = imgs.map(i => {
  const e = Buffer.alloc(16);
  e.writeUInt8(i.w >= 256 ? 0 : i.w, 0); e.writeUInt8(i.h >= 256 ? 0 : i.h, 1); e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(i.b.length, 8); e.writeUInt32LE(offset, 12); offset += i.b.length; return e;
});
fs.writeFileSync(out, Buffer.concat([header, ...dir, ...imgs.map(i => i.b)]));
