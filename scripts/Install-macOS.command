#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_SRC="$SCRIPT_DIR/MASTERBRAIN.app"
APP_DST="/Applications/MASTERBRAIN.app"

echo "================================================="
echo "  MASTERBRAIN IDE — macOS One-Click Installer"
echo "================================================="

# Auto-extract matching zip if MASTERBRAIN.app is not yet unzipped
if [ ! -d "$APP_SRC" ]; then
  ARCH="$(uname -m)"
  if [ "$ARCH" = "arm64" ]; then
    CAND_ZIP="$(ls "$SCRIPT_DIR"/MASTERBRAIN-*-mac-arm64.zip "$SCRIPT_DIR"/*mac-arm64*.zip 2>/dev/null | head -n 1 || true)"
  else
    CAND_ZIP="$(ls "$SCRIPT_DIR"/MASTERBRAIN-*-mac-x64.zip "$SCRIPT_DIR"/*mac-x64*.zip 2>/dev/null | head -n 1 || true)"
  fi
  if [ -n "${CAND_ZIP:-}" ] && [ -f "$CAND_ZIP" ]; then
    echo "0) Extracting $(basename "$CAND_ZIP")..."
    ditto -x -k "$CAND_ZIP" "$SCRIPT_DIR"
  fi
fi

if [ ! -d "$APP_SRC" ]; then
  echo "Error: 'MASTERBRAIN.app' not found next to this script."
  echo "Please place MASTERBRAIN-2.0.0-mac-arm64.zip (or mac-x64.zip) or extracted MASTERBRAIN.app next to this script."
  read -p "Press Enter to exit..."
  exit 1
fi

echo "1) Installing MASTERBRAIN.app to /Applications..."
rm -rf "$APP_DST"
ditto "$APP_SRC" "$APP_DST"

echo "2) Clearing macOS Gatekeeper quarantine & applying local ad-hoc signature..."
xattr -cr "$APP_DST" || true
chmod +x "$APP_DST/Contents/Resources/bin/jetlite-core" || true
codesign --force --deep --sign - "$APP_DST" >/dev/null 2>&1 || true

echo "3) Launching MASTERBRAIN..."
open "$APP_DST"
echo "Done! You can now launch MASTERBRAIN anytime from /Applications or Spotlight."
