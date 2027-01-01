#!/usr/bin/env bash
# MASTERBRAIN Unified GitHub + Google Drive (+ Optional Vercel Portal) Dual-Sync Script
# Usage:
#   bash scripts/sync-all.sh "feat: summary of changes"                     # Auto patch bump + full rebuild + GitHub + Google Drive + Vercel
#   bash scripts/sync-all.sh --bump minor "feat: major new module"          # Auto minor bump + full rebuild + triple-sync
#   bash scripts/sync-all.sh --no-bump "feat: already bumped VERSION"       # Keep current VERSION + full rebuild + triple-sync
#   bash scripts/sync-all.sh --docs-only "docs: update README guide"        # Fast doc/source-tarball refresh + GitHub + Drive sync
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

DOCS_ONLY=0
BUMP_KIND="patch"
while [ $# -gt 0 ]; do
  case "${1:-}" in
    --docs-only)
      DOCS_ONLY=1
      BUMP_KIND="none"
      shift
      ;;
    --no-bump)
      BUMP_KIND="none"
      shift
      ;;
    --bump)
      BUMP_KIND="${2:-patch}"
      shift 2
      ;;
    *)
      break
      ;;
  esac
done

COMMIT_MSG="${1:-chore: sync MASTERBRAIN updates to GitHub and Google Drive}"
BUILD_TS="$(date -u +%s)"
export MASTERBRAIN_BUILD_TIMESTAMP="$BUILD_TS"

if [ "$DOCS_ONLY" -eq 0 ] && [ "$BUMP_KIND" != "none" ]; then
  APP_VERSION="$(python3 "$ROOT/scripts/bump-version.py" --bump "$BUMP_KIND")"
  echo "==> Auto-bumped MASTERBRAIN SemVer (${BUMP_KIND}) -> v${APP_VERSION}"
else
  APP_VERSION="$(python3 "$ROOT/scripts/bump-version.py" --sync)"
  echo "==> Using MASTERBRAIN SemVer -> v${APP_VERSION}"
fi
export MASTERBRAIN_VERSION="$APP_VERSION"

if [ "$DOCS_ONLY" -eq 0 ]; then
  echo "==> [1/4] Running MASTERBRAIN 5-Stage Regression Gate..."
  bash "$ROOT/scripts/run-regression-suite.sh"

  echo "==> [2/4] Rebuilding all cross-platform installers (v${APP_VERSION}) & SHA-256 release manifest..."
  MASTERBRAIN_VERSION="$APP_VERSION" MASTERBRAIN_BUILD_TIMESTAMP="$BUILD_TS" bash "$ROOT/scripts/package-all.sh"
else
  echo "==> [1/4] Refreshing release docs & clean MIT source archive (--docs-only, v${APP_VERSION})..."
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
    --exclude='./portal/evergreen-gateway/node_modules' \
    --exclude='./dist' \
    --exclude='./.git' \
    --transform='s,^\.,MASTERBRAIN,' \
    -czf "$ROOT/dist/release/MASTERBRAIN-${APP_VERSION}-source.tar.gz" .

# If source.tar.gz size/hash updated, sync manifest commit & hash once more cleanly
MASTERBRAIN_VERSION="$APP_VERSION" MASTERBRAIN_BUILD_TIMESTAMP="$BUILD_TS" python3 "$ROOT/scripts/generate-manifest.py"
git add release-manifest.json portal/evergreen-gateway/masterbrain/manifest.json desktop/build-meta.json
if ! git diff --cached --quiet; then
  git commit -m "chore(release): v${APP_VERSION} release-manifest.json (buildTimestamp=$BUILD_TS)"
  git push origin main
fi
# Purge jsDelivr CDN edge cache immediately so China direct mirrors serve the brand-new manifest right away
curl -fsSL --max-time 8 "https://purge.jsdelivr.net/gh/ZhifuXue/MASTERBRAIN@main/release-manifest.json" >/dev/null 2>&1 || true

echo "==> [4/4] Syncing v${APP_VERSION} deliverables to dedicated Google Drive folder..."
if [ -f "$HOME/.masterbrain-gdrive.env" ]; then
  # shellcheck disable=SC1090
  source "$HOME/.masterbrain-gdrive.env"
fi
GDRIVE="${GDRIVE_CLI:-/opt/antigravity/plugins/gdrive/skills/gdrive/scripts/gdrive}"
gdrive_sync_file() {
  local id="$1"
  local file="$2"
  local new_name="${3:-}"
  local attempt=1
  while [ "$attempt" -le 8 ]; do
    if "$GDRIVE" mutate update "$id" "$file"; then
      if [ -n "$new_name" ]; then
        local r_attempt=1
        while [ "$r_attempt" -le 5 ]; do
          if "$GDRIVE" mutate rename "$id" "$new_name"; then
            break
          fi
          sleep $((r_attempt * 8))
          r_attempt=$((r_attempt + 1))
        done
      fi
      return 0
    fi
    local wait_s=$((attempt * 12))
    echo "RETRY $attempt/8 for $(basename "$file") after ${wait_s}s..."
    sleep "$wait_s"
    attempt=$((attempt + 1))
  done
  echo "ERROR: Failed to update $(basename "$file") ($id) after 8 attempts"
  return 1
}

if [ -x "$GDRIVE" ] && [ -n "${GDRIVE_ID_README:-}" ]; then
  "$GDRIVE" auth status >/dev/null
  REL="$ROOT/dist/release"

  gdrive_sync_file "$GDRIVE_ID_README" "$REL/README.md"
  sleep 2
  gdrive_sync_file "$GDRIVE_ID_LICENSE" "$REL/LICENSE"
  sleep 2
  gdrive_sync_file "$GDRIVE_ID_MAC_CMD" "$REL/Install-macOS.command"
  sleep 2
  gdrive_sync_file "$GDRIVE_ID_SOURCE" "$REL/MASTERBRAIN-${APP_VERSION}-source.tar.gz" "MASTERBRAIN-${APP_VERSION}-source.tar.gz"

  if [ "$DOCS_ONLY" -eq 0 ]; then
    sleep 3
    gdrive_sync_file "$GDRIVE_ID_MAC_ARM64" "$REL/MASTERBRAIN-${APP_VERSION}-mac-arm64.zip" "MASTERBRAIN-${APP_VERSION}-mac-arm64.zip"
    sleep 3
    gdrive_sync_file "$GDRIVE_ID_MAC_X64" "$REL/MASTERBRAIN-${APP_VERSION}-mac-x64.zip" "MASTERBRAIN-${APP_VERSION}-mac-x64.zip"
    sleep 3
    gdrive_sync_file "$GDRIVE_ID_WIN_SETUP" "$REL/MASTERBRAIN-Setup-${APP_VERSION}-win-x64.exe" "MASTERBRAIN-Setup-${APP_VERSION}-win-x64.exe"
    sleep 3
    gdrive_sync_file "$GDRIVE_ID_WIN_ZIP" "$REL/MASTERBRAIN-${APP_VERSION}-win-x64.zip" "MASTERBRAIN-${APP_VERSION}-win-x64.zip"
  fi

  echo "==> Dual-Sync Complete for v${APP_VERSION} (GitHub main + Google Drive MASTERBRAIN folder)!"
else
  echo "WARN: gdrive CLI or ~/.masterbrain-gdrive.env not configured; GitHub push succeeded, skipped Google Drive upload."
fi

if [ -n "${VERCEL_TOKEN:-}" ] || [ -f "$HOME/.masterbrain-vercel.env" ]; then
  bash "$ROOT/scripts/deploy-evergreen-portal.sh"
fi

