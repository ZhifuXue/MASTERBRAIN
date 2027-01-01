#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP_VERSION="$(python3 "$ROOT/scripts/bump-version.py" --sync)"
BUILD_TS="${MASTERBRAIN_BUILD_TIMESTAMP:-$(date -u +%s)}"
export MASTERBRAIN_BUILD_TIMESTAMP="$BUILD_TS"
export MASTERBRAIN_VERSION="$APP_VERSION"

echo "==> [1/4] Cross-compiling MASTERBRAIN v${APP_VERSION} Go native core (CGO_ENABLED=0, buildTimestamp=$BUILD_TS)..."
mkdir -p "$ROOT/desktop/bin/mac-arm64" \
         "$ROOT/desktop/bin/mac-x64" \
         "$ROOT/desktop/bin/win-x64" \
         "$ROOT/desktop/bin/linux-x64"
rm -rf "$ROOT/dist/release"
mkdir -p "$ROOT/dist/release"

python3 "$ROOT/scripts/generate-manifest.py"

cd "$ROOT/backend"
BUILD_COMMIT="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo dev)"
LDFLAGS="-s -w -X jetlite-core/internal/updater.Version=$APP_VERSION -X jetlite-core/internal/updater.BuildTimestampStr=$BUILD_TS -X jetlite-core/internal/updater.BuildCommit=$BUILD_COMMIT"
CGO_ENABLED=0 GOOS=darwin  GOARCH=arm64 go build -trimpath -ldflags="$LDFLAGS" -o "$ROOT/desktop/bin/mac-arm64/jetlite-core" .
CGO_ENABLED=0 GOOS=darwin  GOARCH=amd64 go build -trimpath -ldflags="$LDFLAGS" -o "$ROOT/desktop/bin/mac-x64/jetlite-core" .
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags="$LDFLAGS" -o "$ROOT/desktop/bin/win-x64/jetlite-core.exe" .
CGO_ENABLED=0 GOOS=linux   GOARCH=amd64 go build -trimpath -ldflags="$LDFLAGS" -o "$ROOT/desktop/bin/linux-x64/jetlite-core" .
chmod +x "$ROOT/desktop/bin/mac-arm64/jetlite-core" \
         "$ROOT/desktop/bin/mac-x64/jetlite-core" \
         "$ROOT/desktop/bin/linux-x64/jetlite-core"

ls -lh "$ROOT/desktop/bin/"*/*

echo "==> [2/4] Building lazy-split React + Monaco + XTerm frontend..."
cd "$ROOT/frontend"
npm run build

echo "==> [3/4] Generating Ultra-HD 1024px MASTERBRAIN icons & packaging Electron apps (v${APP_VERSION})..."
cp "$ROOT/frontend/public/favicon.svg" "$ROOT/desktop/assets/icon.svg"
python3 "$ROOT/scripts/generate-icons.py"
cd "$ROOT/desktop"
rm -rf "$ROOT/dist/installers"
if [ -n "${CSC_LINK:-}" ] && [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_APP_SPECIFIC_PASSWORD:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; then
  echo "  -> Apple Developer ID & Notarization credentials detected; signing & notarizing macOS bundles..."
  npx electron-builder --mac zip --arm64 --x64 -c.mac.hardenedRuntime=true -c.mac.notarize=true
else
  npx electron-builder --mac zip --arm64 --x64
fi
npx electron-builder --win zip --x64

# Inject UltraLite (~18MB native-core + system Edge/Chrome App-Mode launcher) into Windows unpacked folder before NSIS
cat > "$ROOT/dist/installers/win-unpacked/MASTERBRAIN-UltraLite.cmd" <<'EOF'
@echo off
chcp 65001 > nul
setlocal
set "DIR=%~dp0"
start "" /B "%DIR%resources\bin\jetlite-core.exe" --host 127.0.0.1 --port 47921 --static "%DIR%resources\renderer"
timeout /t 1 /nobreak >nul
where msedge >nul 2>nul && (start "" msedge --app=http://127.0.0.1:47921 & exit /b 0)
start "" http://127.0.0.1:47921
EOF

NSIS_CACHE="$HOME/.cache/electron-builder/nsis/nsis-3.0.4.1"
if [ -x "$NSIS_CACHE/linux/makensis" ]; then
  NSISDIR="$NSIS_CACHE" "$NSIS_CACHE/linux/makensis" "-DAPP_VERSION=${APP_VERSION}" "$ROOT/scripts/windows-installer.nsi"
fi

echo "==> [4/4] Assembling final MASTERBRAIN v${APP_VERSION} release artifacts, clean MIT source archive & SHA-256 manifest..."
cp "$ROOT/scripts/Install-macOS.command" "$ROOT/dist/release/Install-macOS.command"
chmod +x "$ROOT/dist/release/Install-macOS.command"
cp "$ROOT/README.md" "$ROOT/dist/release/README.md"
cp "$ROOT/LICENSE" "$ROOT/dist/release/LICENSE"

for f in "$ROOT/dist/installers/"*.zip "$ROOT/dist/installers/"*.exe; do
  [ -e "$f" ] && cp "$f" "$ROOT/dist/release/"
done

cd "$ROOT"
tar --exclude='./frontend/node_modules' \
    --exclude='./frontend/dist' \
    --exclude='./desktop/node_modules' \
    --exclude='./desktop/bin' \
    --exclude='./dist' \
    --exclude='./.git' \
    --transform='s,^\.,MASTERBRAIN,' \
    -czf "$ROOT/dist/release/MASTERBRAIN-${APP_VERSION}-source.tar.gz" .

# Refresh release-manifest.json & portal manifest with exact SHA-256 hashes & byte sizes of the built packages
MASTERBRAIN_VERSION="$APP_VERSION" MASTERBRAIN_BUILD_TIMESTAMP="$BUILD_TS" python3 "$ROOT/scripts/generate-manifest.py"

echo "==> MASTERBRAIN v${APP_VERSION} Release files ready in $ROOT/dist/release:"
ls -lh "$ROOT/dist/release"
