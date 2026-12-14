#!/usr/bin/env bash
# Deploy MASTERBRAIN Download & Auto-Update Portal to https://evergreen-8b.vercel.app/masterbrain
# Preserves 100% of Evergreen-8B root & /v1/* Cloudflare Worker rewrites via portal/evergreen-gateway/vercel.json.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORTAL_DIR="$ROOT/portal/evergreen-gateway"

if [ ! -f "$PORTAL_DIR/masterbrain/manifest.json" ]; then
  python3 "$ROOT/scripts/generate-manifest.py"
fi

if [ -z "${VERCEL_TOKEN:-}" ] && [ -f "$HOME/.masterbrain-vercel.env" ]; then
  # shellcheck disable=SC1090
  source "$HOME/.masterbrain-vercel.env"
fi

if [ -z "${VERCEL_TOKEN:-}" ]; then
  echo "INFO: VERCEL_TOKEN is not set in environment; portal bundle is ready at $PORTAL_DIR."
  echo "To publish live to https://evergreen-8b.vercel.app/masterbrain, run:"
  echo "  VERCEL_TOKEN=<your_token> bash scripts/deploy-evergreen-portal.sh"
  exit 0
fi

echo "==> Deploying Evergreen-8B Gateway + /masterbrain Installer Portal to Vercel Production..."
cd "$PORTAL_DIR"
npx --yes vercel deploy --prod --yes --token "$VERCEL_TOKEN"
echo "==> Live at: https://evergreen-8b.vercel.app/masterbrain"
