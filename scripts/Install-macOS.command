#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_SRC="$SCRIPT_DIR/MASTERBRAIN.app"
APP_DST="/Applications/MASTERBRAIN.app"
SILENT=0
CUSTOM_ZIP=""

while [ $# -gt 0 ]; do
  case "$1" in
    --silent|-s)
      SILENT=1
      shift
      ;;
    --zip)
      CUSTOM_ZIP="${2:-}"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

echo "============================================================="
echo "  MASTERBRAIN IDE — macOS One-Click Non-Destructive Installer"
echo "============================================================="

STAGE_DIR=""
cleanup() {
  if [ -n "$STAGE_DIR" ] && [ -d "$STAGE_DIR" ]; then
    rm -rf "$STAGE_DIR"
  fi
}
trap cleanup EXIT

# Auto-extract matching zip if MASTERBRAIN.app is not yet unzipped
if [ -n "$CUSTOM_ZIP" ] && [ -f "$CUSTOM_ZIP" ]; then
  STAGE_DIR="$(mktemp -d /tmp/masterbrain-macos-upgrade.XXXXXX)"
  echo "0) Extracting $(basename "$CUSTOM_ZIP")..."
  ditto -x -k "$CUSTOM_ZIP" "$STAGE_DIR"
  APP_SRC="$STAGE_DIR/MASTERBRAIN.app"
elif [ ! -d "$APP_SRC" ]; then
  ARCH="$(uname -m)"
  if [ "$ARCH" = "arm64" ]; then
    CAND_ZIP="$(ls "$SCRIPT_DIR"/MASTERBRAIN-*-mac-arm64.zip "$SCRIPT_DIR"/*mac-arm64*.zip 2>/dev/null | head -n 1 || true)"
  else
    CAND_ZIP="$(ls "$SCRIPT_DIR"/MASTERBRAIN-*-mac-x64.zip "$SCRIPT_DIR"/*mac-x64*.zip 2>/dev/null | head -n 1 || true)"
  fi
  if [ -n "${CAND_ZIP:-}" ] && [ -f "$CAND_ZIP" ]; then
    STAGE_DIR="$(mktemp -d /tmp/masterbrain-macos-upgrade.XXXXXX)"
    echo "0) Extracting $(basename "$CAND_ZIP")..."
    ditto -x -k "$CAND_ZIP" "$STAGE_DIR"
    APP_SRC="$STAGE_DIR/MASTERBRAIN.app"
  fi
fi

if [ ! -d "$APP_SRC" ]; then
  echo "Error: 'MASTERBRAIN.app' not found next to this script."
  echo "Please place MASTERBRAIN-2.0.0-mac-arm64.zip (or mac-x64.zip) or extracted MASTERBRAIN.app next to this script."
  if [ "$SILENT" -eq 0 ]; then
    read -p "Press Enter to exit..."
  fi
  exit 1
fi

# Gracefully close running MASTERBRAIN first so open project, tabs & drafts flush cleanly to ~/.jetlite/state.json
if pgrep -x "MASTERBRAIN" >/dev/null 2>&1; then
  echo "1) Gracefully saving active session & closing running MASTERBRAIN..."
  osascript -e 'tell application "MASTERBRAIN" to quit' >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6; do
    pgrep -x "MASTERBRAIN" >/dev/null 2>&1 || break
    sleep 0.5
  done
  pkill -x "jetlite-core" >/dev/null 2>&1 || true
fi

echo "2) Atomically installing MASTERBRAIN.app to /Applications (100% preserving ~/.jetlite user data & open projects)..."
rm -rf "${APP_DST}.new"
ditto "$APP_SRC" "${APP_DST}.new"

echo "3) Clearing macOS Gatekeeper quarantine & applying local ad-hoc signature..."
xattr -cr "${APP_DST}.new" 2>/dev/null || true
xattr -rd com.apple.quarantine "${APP_DST}.new" 2>/dev/null || true
chmod +x "${APP_DST}.new/Contents/Resources/bin/jetlite-core" || true
codesign --force --deep --sign - "${APP_DST}.new" >/dev/null 2>&1 || true

rm -rf "$APP_DST" 2>/dev/null || sudo rm -rf "$APP_DST"
mv "${APP_DST}.new" "$APP_DST" 2>/dev/null || sudo mv "${APP_DST}.new" "$APP_DST"
if xattr "$APP_DST" 2>/dev/null | grep -q "com.apple.quarantine"; then
  sudo xattr -rd com.apple.quarantine "$APP_DST" 2>/dev/null || true
fi

echo "4) Launching MASTERBRAIN (restoring your projects, tabs & configurations)..."
open "$APP_DST"
echo "Done! All settings, AI keys, DB connections, plugins & open project states (~/.jetlite) were 100% preserved."
