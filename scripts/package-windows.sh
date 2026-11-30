#!/usr/bin/env bash
# Build the double-click Windows package: bundled node.exe + compiled app + production libraries (Windows builds).
# Needs: mingw-w64 (x86_64-w64-mingw32-gcc, windres), zip, internet access to nodejs.org and GitHub (prebuilt SQLite).
# Usage: scripts/package-windows.sh        (output: release/AppleSpringsLibrary-<version>-windows-x64.zip)
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="$(node -p "require('./package.json').version")"
NODE_VERSION="${NODE_VERSION:-$(node -v)}"      # the Windows node.exe: the Node version the app is tested on (or NODE_VERSION=vX.Y.Z)
NAME="AppleSpringsLibrary-$VERSION-windows-x64"
OUT="release/$NAME"
rm -rf "$OUT" "release/$NAME.zip"
mkdir -p "$OUT/app/runtime" release/cache

echo "• Compiling"
npx tsc -p .

echo "• Copying application files"
cp -r dist public migrations models launcher docs .npmrc package.json package-lock.json README.md CHANGELOG.md .env.example "$OUT/app/"

# Full-size package on purpose (the owner's choice): ship every installed library file. Don't strip files to make the
# download smaller; removing Tesseract engine files has broken the backup photo reader before.
echo "• Installing production libraries"
(cd "$OUT/app" && npm ci --omit=dev --no-audit --no-fund >/dev/null && rm -rf node_modules/.bin)
# Text recognition: keep only the compact English model the app uses.
rm -rf "$OUT/app/node_modules/@tesseract.js-data/eng/4.0.0"
# Photo text reader engine (ONNX Runtime): keep only this system's files (win32/x64), never the GPU add-ons.
find "$OUT/app/node_modules/onnxruntime-node/bin" -mindepth 2 -maxdepth 2 -type d ! -name win32 -exec rm -rf {} +
find "$OUT/app/node_modules/onnxruntime-node/bin" -mindepth 3 -maxdepth 3 -type d ! -name x64 -exec rm -rf {} +
rm -f "$OUT/app/node_modules/onnxruntime-node/bin/"*/linux/x64/libonnxruntime_providers_{cuda,tensorrt}.so
echo "• Swapping in the Windows build of SQLite (better-sqlite3)"
(cd "$OUT/app/node_modules/better-sqlite3" && rm -rf build && "$PWD/../../../../../node_modules/.bin/prebuild-install" --platform=win32 --arch=x64 --target="${NODE_VERSION#v}" --runtime=node)
file "$OUT/app/node_modules/better-sqlite3/build/Release/better_sqlite3.node" | grep -q "MS Windows" || { echo "Windows SQLite build missing"; exit 1; }

echo "• Bundling Node.js $NODE_VERSION for Windows"
ZIPFILE="release/cache/node-$NODE_VERSION-win-x64.zip"
if [ ! -f "$ZIPFILE" ]; then     # download to a temporary name (resuming if cut off), so a broken file is never reused
  for _ in 1 2 3 4 5; do curl -fsSL --retry 3 -C - -o "$ZIPFILE.part" "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-win-x64.zip" && break; sleep 3; done
  mv "$ZIPFILE.part" "$ZIPFILE"
fi
curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" | grep " node-$NODE_VERSION-win-x64.zip\$" | \
  sed "s#node-$NODE_VERSION-win-x64.zip#$ZIPFILE#" | sha256sum -c - >/dev/null
unzip -q -j -o "$ZIPFILE" "node-$NODE_VERSION-win-x64/node.exe" "node-$NODE_VERSION-win-x64/LICENSE" -d "$OUT/app/runtime"
mv "$OUT/app/runtime/LICENSE" "$OUT/app/runtime/NODE-LICENSE"

echo "• Building Start Library.exe and Stop Library.exe"
TMPO="$(mktemp -d)"
x86_64-w64-mingw32-windres launcher/win/icon.rc -O coff -o "$TMPO/icon.o"
x86_64-w64-mingw32-gcc -municode -mwindows -Os -s -DSCRIPT='L"start.mjs"' launcher/win/launcher.c "$TMPO/icon.o" -o "$OUT/Start Library.exe"
x86_64-w64-mingw32-gcc -municode -mwindows -Os -s -DSCRIPT='L"stop.mjs"'  launcher/win/launcher.c "$TMPO/icon.o" -o "$OUT/Stop Library.exe"
rm -rf "$TMPO"
# Windows-style line endings so Notepad shows the read-me properly.
sed 's/$/\r/' launcher/win/READ-ME-FIRST.txt > "$OUT/READ ME FIRST.txt"
# Linux-only launcher files are not needed on Windows.
rm -f "$OUT/app/launcher/"*.sh "$OUT/app/launcher/launcher.c"

echo "• Zipping"
(cd release && zip -qr -X "$NAME.zip" "$NAME")
ls -lh "release/$NAME.zip"
