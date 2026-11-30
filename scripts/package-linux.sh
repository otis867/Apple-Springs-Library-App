#!/usr/bin/env bash
# Build the double-click Linux package: bundled Node.js runtime + compiled app + production libraries.
# Usage: scripts/package-linux.sh            (output: release/AppleSpringsLibrary-<version>-linux-x64.zip)
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="$(node -p "require('./package.json').version")"
NODE_VERSION="$(node -v)"                       # bundle the same Node version the native modules are built for
NAME="AppleSpringsLibrary-$VERSION"
OUT="release/$NAME"
rm -rf "$OUT" "release/$NAME-linux-x64.zip"
mkdir -p "$OUT/app/runtime" release/cache

echo "• Compiling"
npx tsc -p .

echo "• Copying application files"
cp -r dist public migrations models launcher docs .npmrc src test package.json package-lock.json tsconfig.json eslint.config.js \
      README.md ARCHITECTURE.md REQUIREMENTS_CHECKLIST.md CHANGELOG.md PROJECT_BRIEF.txt .env.example "$OUT/app/"

# Full-size package on purpose (the owner's choice): ship every installed library file. Don't strip files to make the
# download smaller; removing Tesseract engine files has broken the backup photo reader before.
echo "• Installing production libraries"
(cd "$OUT/app" && npm ci --omit=dev --ignore-scripts=false --no-audit --no-fund >/dev/null && rm -rf node_modules/.bin)
# Text recognition: keep only the compact English model the app uses.
rm -rf "$OUT/app/node_modules/@tesseract.js-data/eng/4.0.0"
# Photo text reader engine (ONNX Runtime): keep only this system's files (linux/x64), never the GPU add-ons.
find "$OUT/app/node_modules/onnxruntime-node/bin" -mindepth 2 -maxdepth 2 -type d ! -name linux -exec rm -rf {} +
find "$OUT/app/node_modules/onnxruntime-node/bin" -mindepth 3 -maxdepth 3 -type d ! -name x64 -exec rm -rf {} +
rm -f "$OUT/app/node_modules/onnxruntime-node/bin/"*/linux/x64/libonnxruntime_providers_{cuda,tensorrt}.so

echo "• Bundling Node.js $NODE_VERSION"
TARBALL="release/cache/node-$NODE_VERSION-linux-x64.tar.xz"
[ -f "$TARBALL" ] || curl -fsSL -o "$TARBALL" "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-x64.tar.xz"
curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" | grep " node-$NODE_VERSION-linux-x64.tar.xz\$" | \
  sed "s#node-$NODE_VERSION-linux-x64.tar.xz#$TARBALL#" | sha256sum -c - >/dev/null
tar -xJf "$TARBALL" -C release/cache "node-$NODE_VERSION-linux-x64/bin/node" "node-$NODE_VERSION-linux-x64/LICENSE"
cp "release/cache/node-$NODE_VERSION-linux-x64/bin/node" "$OUT/app/runtime/node"
cp "release/cache/node-$NODE_VERSION-linux-x64/LICENSE" "$OUT/app/runtime/NODE-LICENSE"
chmod 755 "$OUT/app/runtime/node"

echo "• Building double-click launchers"
gcc -static -Os -s -DSCRIPT='"start.sh"' launcher/launcher.c -o "$OUT/Start Library"
gcc -static -Os -s -DSCRIPT='"stop.sh"'  launcher/launcher.c -o "$OUT/Stop Library"
chmod 755 "$OUT/Start Library" "$OUT/Stop Library" "$OUT/app/launcher/"*.sh
cp launcher/READ-ME-FIRST.txt "$OUT/READ ME FIRST.txt"

echo "• Zipping (file permissions preserved)"
(cd release && zip -qr -X "$NAME-linux-x64.zip" "$NAME")
ls -lh "release/$NAME-linux-x64.zip"
