#!/bin/sh
set -e

echo ">>> [Xcode Cloud] Running ci_post_clone.sh for Guess The Fart..."
cd "$CI_PRIMARY_REPOSITORY_PATH"

# Ensure Node.js is available on Xcode Cloud runner
if ! command -v node >/dev/null 2>&1; then
  echo ">>> Installing Node.js via Homebrew..."
  brew install node
fi

echo ">>> Node version: $(node -v)"
echo ">>> Installing npm dependencies..."
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi

echo ">>> Syncing web assets into www/ and Capacitor iOS..."
node scripts/sync_ios.mjs
npx cap sync ios

echo ">>> [Xcode Cloud] ci_post_clone.sh complete!"
