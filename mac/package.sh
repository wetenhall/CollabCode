#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$(node -v)" != "v24.18.0" ]]; then
 echo "Use Node 24.18.0 to match mac/NODE-LICENSE.txt." >&2
 exit 1
fi
target="release/0.2/CollabCode.app"
contents="$target/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources" dist/swiftcache
cp mac/Info.plist "$contents"
node stage.mjs darwin "$contents/Resources"
cp "$(command -v node)" "$contents/MacOS/node"
for arch in arm64 x86_64; do
  lipo "$contents/MacOS/node" -verify_arch "$arch"
  swiftc -module-cache-path dist/swiftcache -target "$arch-apple-macosx14.0" -O mac/App.swift -o "dist/desktop-$arch"
  for file in pty.node spawn-helper; do
    codesign --force --sign - "$contents/Resources/node_modules/node-pty/prebuilds/darwin-${arch/x86_64/x64}/$file"
  done
done
lipo -create dist/desktop-arm64 dist/desktop-x86_64 -output "$contents/MacOS/CollabCode"
codesign --force --sign - "$contents/MacOS/node"
codesign --force --sign - "$target"
codesign --verify --deep --strict "$target"
ditto -c -k --keepParent "$target" release/0.2/CollabCode-mac.zip
