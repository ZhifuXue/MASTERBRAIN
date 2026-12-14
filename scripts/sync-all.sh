#!/usr/bin/env bash
# MASTERBRAIN Unified GitHub + Google Drive (+ Optional Vercel Portal) Dual-Sync Script
# Usage:
#   bash scripts/sync-all.sh "feat: summary of changes"              # Full rebuild + GitHub push + Google Drive 8-file sync
#   bash scripts/sync-all.sh --docs-only "docs: update README guide" # Fast doc/source-tarball refresh + GitHub push + Drive sync
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DOCS_ONLY=0
if [ "${1:-}" = "--docs-only" ]; then
  DOCS_ONLY=1
  shift
fi

COMMIT_MSG="${1:-chore: sync MASTERBRAIN updates to GitHub and Google Drive}"
BUILD_TS="$(date -u +%s)"
export MASTERBRAIN_BUILD_TIMESTAMP="$BUILD_TS"

if [ "$DOCS_ONLY" -eq 0 ]; then
  echo "==> [1/4] Running MASTERBRAIN 5-Stage Regression Gate..."
  bash "$ROOT/scripts/run-regression-suite.sh"

  echo "==> [2/4] Rebuilding all cross-platform installers & SHA-256 release manifest..."
  MASTERBRAIN_BUILD_TIMESTAMP="$BUILD_TS" bash "$ROOT/scripts/package-all.sh"
else
  echo "==> [1/4] Refreshing release docs & clean MIT source archive (--docs-only)..."
  mkdir -p "$ROOT/dist/release"
  cp "$ROOT/README.md" "$ROOT/dist/release/README.md"
  cp "$ROOT/LICENSE" "$ROOT/dist/release/LICENSE"
  cp "$ROOT/scripts/Install-macOS.command" "$ROOT/dist/release/Install-macOS.command"
  chmod +x "$ROOT/dist/release/Install-macOS.command"
fi

echo "==> [3/4] Committing & pushing to GitHub (origin/main)..."
git add .
if git diff --cached --name-only | grep -E '\.(exe|zip|tar\.gz|dmg)$|^dist/|node_modules/'; then
  echo "ERROR: Refusing to commit binary build artifacts to Git!"
  exit 1
fi
if ! git diff --cached --quiet; then
  git commit -m "$COMMIT_MSG"
fi
git push origin main

# Re-pack source archive AFTER final commit so source.tar.gz matches GitHub HEAD 1:1
tar --exclude='./frontend/node_modules' \
    --exclude='./frontend/dist' \
    --exclude='./desktop/node_modules' \
    --exclude='./desktop/bin' \
    --exclude='./dist' \
    --exclude='./.git' \
    --transform='s,^\.,MASTERBRAIN,' \
    -czf "$ROOT/dist/release/MASTERBRAIN-2.0.0-source.tar.gz" .

# If source.tar.gz size/hash updated, sync manifest commit & hash once more cleanly
MASTERBRAIN_BUILD_TIMESTAMP="$BUILD_TS" python3 "$ROOT/scripts/generate-manifest.py"
git add release-manifest.json portal/evergreen-gateway/masterbrain/manifest.json desktop/build-meta.json
if ! git diff --cached --quiet; then
  git commit -m "chore(release): update release-manifest.json (buildTimestamp=$BUILD_TS)"
  git push origin main
fi

echo "==> [4/4] Syncing deliverables to dedicated Google Drive folder..."
if [ -f "$HOME/.masterbrain-gdrive.env" ]; then
  # shellcheck disable=SC1090
  source "$HOME/.masterbrain-gdrive.env"
fi
GDRIVE="${GDRIVE_CLI:-/opt/antigravity/plugins/gdrive/skills/gdrive/scripts/gdrive}"
if [ -x "$GDRIVE" ] && [ -n "${GDRIVE_ID_README:-}" ]; then
  "$GDRIVE" auth status >/dev/null
  REL="$ROOT/dist/release"

  "$GDRIVE" mutate update "$GDRIVE_ID_README" "$REL/README.md"
  sleep 2
  "$GDRIVE" mutate update "$GDRIVE_ID_LICENSE" "$REL/LICENSE"
  sleep 2
  "$GDRIVE" mutate update "$GDRIVE_ID_MAC_CMD" "$REL/Install-macOS.command"
  sleep 2
  "$GDRIVE" mutate update "$GDRIVE_ID_SOURCE" "$REL/MASTERBRAIN-2.0.0-source.tar.gz"

  if [ "$DOCS_ONLY" -eq 0 ]; then
    sleep 3
    "$GDRIVE" mutate update "$GDRIVE_ID_MAC_ARM64" "$REL/MASTERBRAIN-2.0.0-mac-arm64.zip"
    sleep 3
    "$GDRIVE" mutate update "$GDRIVE_ID_MAC_X64" "$REL/MASTERBRAIN-2.0.0-mac-x64.zip"
    sleep 3
    "$GDRIVE" mutate update "$GDRIVE_ID_WIN_SETUP" "$REL/MASTERBRAIN-Setup-2.0.0-win-x64.exe"
    sleep 3
    "$GDRIVE" mutate update "$GDRIVE_ID_WIN_ZIP" "$REL/MASTERBRAIN-2.0.0-win-x64.zip"
  fi

  echo "==> Dual-Sync Complete (GitHub main + Google Drive MASTERBRAIN folder)!"
else
  echo "WARN: gdrive CLI or ~/.masterbrain-gdrive.env not configured; GitHub push succeeded, skipped Google Drive upload."
fi

if [ -n "${VERCEL_TOKEN:-}" ] || [ -f "$HOME/.masterbrain-vercel.env" ]; then
  bash "$ROOT/scripts/deploy-evergreen-portal.sh"
fi
