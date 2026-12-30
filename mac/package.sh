#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$(node -v)" != "v24.18.0" ]]; then
 echo "Use Node 24.18.0 to match mac/NODE-LICENSE.txt." >&2
 exit 1
fi
version="${CC_BUILD_VERSION:-$(node -p "require('./package.json').version")}"
target="release/$version/CollabCode.app"
contents="$target/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources" dist/swiftcache
bash mac/speech.sh
frameworks=dist/speech/build-apple/whisper.xcframework/macos-arm64_x86_64
mkdir -p "$contents/Frameworks"
ditto "$frameworks/whisper.framework" "$contents/Frameworks/whisper.framework"
codesign --force --sign - "$contents/Frameworks/whisper.framework"
cp dist/speech/ggml-base.en-q5_1.bin mac/WHISPER*-LICENSE.txt "$contents/Resources/"
cp mac/Info.plist "$contents"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${version%%-*}" "$contents/Info.plist"
cp brand/CollabCode.icns "$contents/Resources/"
node stage.mjs darwin "$contents/Resources"
cp "$(command -v node)" "$contents/MacOS/node"
cp mac/App.swift dist/main.swift
for arch in arm64 x86_64; do
  lipo "$contents/MacOS/node" -verify_arch "$arch"
  swiftc -module-cache-path dist/swiftcache -target "$arch-apple-macosx14.0" -O dist/main.swift mac/Dictation.swift -o "dist/desktop-$arch"
  swiftc -module-cache-path dist/swiftcache -target "$arch-apple-macosx14.0" -O -parse-as-library -F "$frameworks" -framework whisper -Xlinker -rpath -Xlinker @executable_path/../Frameworks mac/VoiceWorker.swift -o "dist/voice-$arch"
  for file in pty.node spawn-helper; do
    codesign --force --sign - "$contents/Resources/node_modules/node-pty/prebuilds/darwin-${arch/x86_64/x64}/$file"
  done
done
lipo -create dist/desktop-arm64 dist/desktop-x86_64 -output "$contents/MacOS/CollabCode"
lipo -create dist/voice-arm64 dist/voice-x86_64 -output "$contents/MacOS/VoiceWorker"
codesign --force --sign - "$contents/MacOS/VoiceWorker"
codesign --force --sign - "$contents/MacOS/node"
codesign --force --sign - "$target"
codesign --verify --deep --strict "$target"
ditto -c -k --keepParent "$target" "release/$version/CollabCode-$version-mac.zip"
