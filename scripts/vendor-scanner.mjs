// Copy the camera barcode scanner (barcode-detector ponyfill + ZXing WebAssembly) into public/vendor so it is
// served by the library host itself — no CDN, works without outside internet. Verifies the .wasm checksum.
// Usage: node scripts/vendor-scanner.mjs   (re-run after upgrading the barcode-detector package)
import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
const { ZXING_WASM_SHA256, ZXING_WASM_VERSION } = await import('barcode-detector/ponyfill');
const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'node_modules');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'barcode-detector/package.json'), 'utf8'));
const ponyfill = path.join(root, 'barcode-detector/dist/iife/ponyfill.js');
const nested = path.join(root, 'barcode-detector/node_modules/zxing-wasm/dist/reader/zxing_reader.wasm');
const wasm = fs.existsSync(nested) ? nested : path.join(root, 'zxing-wasm/dist/reader/zxing_reader.wasm');
const sha = crypto.createHash('sha256').update(fs.readFileSync(wasm)).digest('hex');
if (sha !== ZXING_WASM_SHA256) throw new Error(`zxing_reader.wasm checksum mismatch: ${sha} != ${ZXING_WASM_SHA256}`);
fs.mkdirSync('public/vendor', { recursive: true });
// Read the small add-on barcode next to EAN/UPC codes (older paperbacks are identified by it); the ponyfill's
// default ignores it and the BarcodeDetector API has no option for it.
const src = fs.readFileSync(ponyfill, 'utf8');
if (!src.includes('eanAddOnSymbol:`Ignore`')) throw new Error('ponyfill changed: update the add-on setting patch');
fs.writeFileSync('public/vendor/barcode-detector-ponyfill.js', src.replace('eanAddOnSymbol:`Ignore`', 'eanAddOnSymbol:`Read`'));
fs.copyFileSync(wasm, 'public/vendor/zxing_reader.wasm');
fs.writeFileSync('public/vendor/README.txt', `Third-party files served locally (no CDN).
barcode-detector ${pkg.version} (MIT) — dist/iife/ponyfill.js — https://github.com/Sec-ant/barcode-detector
zxing-wasm ${ZXING_WASM_VERSION} (MIT; ZXing-C++ Apache-2.0) — dist/reader/zxing_reader.wasm sha256 ${sha}
Regenerate with: node scripts/vendor-scanner.mjs
`);
console.log(`Vendored barcode-detector ${pkg.version} + zxing-wasm ${ZXING_WASM_VERSION} (sha256 verified).`);
