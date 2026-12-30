#!/bin/bash
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ ! -x node_modules/.bin/esbuild || ! -d relay/node_modules/miniflare ]]; then
  echo 'Install the source dependencies first using npm ci and npm ci --prefix relay.'
  exit 1
fi
npm run demo:accounts
