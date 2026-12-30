#!/bin/bash
set -euo pipefail
# Keep downloads in the ignored build cache. The shipped app uses no network for voice.
mkdir -p dist/speech
cd dist/speech
fetch_checked() {
  local path="$1" sha="$2" url="$3"
  if [[ ! -f "$path" ]]; then
    curl -fsSL --retry 2 --max-time 300 "$url" -o "$path.part"
    echo "$sha  $path.part" | shasum -a 256 -c -
    mv "$path.part" "$path"
  fi
  echo "$sha  $path" | shasum -a 256 -c -
}
fetch_checked whisper.zip af74fed13ea7f2d5ca2a39d9f58ec177713fafd7cab63aef4e27b79f3ceca80b \
  https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-v1.9.2-xcframework.zip
fetch_checked ggml-base.en-q5_1.bin 4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.en-q5_1.bin
unzip -qo whisper.zip 'build-apple/whisper.xcframework/macos-arm64_x86_64/whisper.framework/*'
