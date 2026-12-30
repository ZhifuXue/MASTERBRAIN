#!/usr/bin/env bash
# MASTERBRAIN Zero-Quarantine 1-Line macOS Installer & Seamless Upgrader
# Usage:
#   curl -fsSL https://evergreen-8b.vercel.app/masterbrain/install.sh | bash
#
# Why zero macOS Gatekeeper popups?
#   Just like Homebrew / Rustup / Claude Code, downloading via curl in Terminal never attaches
#   Chrome/Safari's `com.apple.quarantine` extended attribute, and performs local Apple Silicon
#   ad-hoc signing before launching — 100% preserving ~/.jetlite configs, DBs, keys & open tabs.
set -euo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
  echo "❌ This installer is for macOS only. Visit https://evergreen-8b.vercel.app/masterbrain for Windows/Linux."
  exit 1
fi

ARCH_RAW="$(uname -m)"
if [ "$ARCH_RAW" = "arm64" ]; then
  PKG_KEY="mac-arm64"
  ARCH_LABEL="Apple Silicon (arm64)"
else
  PKG_KEY="mac-x64"
  ARCH_LABEL="Intel (x86_64)"
fi

PORTAL_BASE="https://evergreen-8b.vercel.app/masterbrain"
DL_URL="${PORTAL_BASE}/download/${PKG_KEY}"
MANIFEST_URL="${PORTAL_BASE}/manifest.json"

echo "================================================================"
echo "  MASTERBRAIN · macOS 一键免隔离直装 / 无损覆盖升级"
echo "  芯片架构: ${ARCH_LABEL}"
echo "================================================================"

# 1. Gracefully ask running MASTERBRAIN & jetlite-core to flush session snapshot & exit (preserving ~/.jetlite 100%)
if pgrep -x "MASTERBRAIN" >/dev/null 2>&1 || pgrep -x "jetlite-core" >/dev/null 2>&1; then
  echo "==> [1/4] 检测到正在运行的 MASTERBRAIN，正在安全保存会话并退出..."
  osascript -e 'tell application "MASTERBRAIN" to quit' >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if ! pgrep -x "MASTERBRAIN" >/dev/null 2>&1 && ! pgrep -x "jetlite-core" >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done
  pkill -x "MASTERBRAIN" >/dev/null 2>&1 || true
  pkill -x "jetlite-core" >/dev/null 2>&1 || true
  sleep 0.5
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/masterbrain-install.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT
TMP_ZIP="${TMP_DIR}/MASTERBRAIN-${PKG_KEY}.zip"

# 2. Download directly via curl (zero browser com.apple.quarantine attribute!)
echo "==> [2/4] 正在拉取最新 ${ARCH_LABEL} 安装包（无浏览器隔离标记）..."
curl -fL --progress-bar "$DL_URL" -o "$TMP_ZIP"

# Optional SHA-256 integrity verification against live manifest.json
if command -v shasum >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
  EXPECTED_SHA="$(curl -fsSL "$MANIFEST_URL" 2>/dev/null | python3 -c "import sys,json; d=json.load(sys.stdin); print((d.get('packages',{}).get('${PKG_KEY}',{}).get('sha256') or '').strip().lower())" 2>/dev/null || true)"
  if [ -n "$EXPECTED_SHA" ]; then
    ACTUAL_SHA="$(shasum -a 256 "$TMP_ZIP" | awk '{print tolower($1)}')"
    if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
      echo "❌ SHA-256 校验失败 (expected ${EXPECTED_SHA}, got ${ACTUAL_SHA})"
      exit 1
    fi
    echo "    ✓ SHA-256 完整性校验通过 (${ACTUAL_SHA:0:16}...)"
  fi
fi

# 3. Extract & prepare app bundle in staging dir
echo "==> [3/4] 正在解压并完成本机架构签名..."
STAGE_DIR="${TMP_DIR}/stage"
mkdir -p "$STAGE_DIR"
ditto -x -k "$TMP_ZIP" "$STAGE_DIR"

NEW_APP="${STAGE_DIR}/MASTERBRAIN.app"
if [ ! -d "$NEW_APP" ]; then
  NEW_APP="$(find "$STAGE_DIR" -maxdepth 2 -name "MASTERBRAIN.app" -type d | head -n 1 || true)"
fi
if [ -z "$NEW_APP" ] || [ ! -d "$NEW_APP" ]; then
  echo "❌ 未在压缩包中找到 MASTERBRAIN.app"
  exit 1
fi

xattr -cr "$NEW_APP" 2>/dev/null || true
chmod +x "$NEW_APP/Contents/Resources/bin/jetlite-core" 2>/dev/null || true
codesign --force --deep --sign - "$NEW_APP" >/dev/null 2>&1 || true

# Prefer /Applications so Dock/Spotlight always point to one canonical bundle.
# If an older copy in /Applications was installed with sudo (root-owned), safely replace it via sudo and restore user ownership!
INSTALL_DIR="/Applications"
TARGET_APP="/Applications/MASTERBRAIN.app"
ME_USER="$(id -un)"

if [ -w "/Applications" ] && ( [ ! -e "$TARGET_APP" ] || [ -w "$TARGET_APP" ] ); then
  rm -rf "${TARGET_APP}.new"
  ditto "$NEW_APP" "${TARGET_APP}.new"
  rm -rf "$TARGET_APP"
  mv "${TARGET_APP}.new" "$TARGET_APP"
elif [ -e "$TARGET_APP" ] || [ -d "/Applications" ]; then
  echo "    ℹ 检测到 /Applications 需要管理员权限来覆盖旧版本（输入开机密码一次即可，后续应用内升级永久免密）..."
  sudo rm -rf "${TARGET_APP}.new"
  sudo ditto "$NEW_APP" "${TARGET_APP}.new"
  sudo rm -rf "$TARGET_APP"
  sudo mv "${TARGET_APP}.new" "$TARGET_APP"
  sudo chown -R "${ME_USER}:staff" "$TARGET_APP"
  xattr -cr "$TARGET_APP" 2>/dev/null || true
else
  INSTALL_DIR="$HOME/Applications"
  mkdir -p "$INSTALL_DIR"
  TARGET_APP="${INSTALL_DIR}/MASTERBRAIN.app"
  rm -rf "${TARGET_APP}.new"
  ditto "$NEW_APP" "${TARGET_APP}.new"
  rm -rf "$TARGET_APP"
  mv "${TARGET_APP}.new" "$TARGET_APP"
fi

# Clean up any stale duplicate in ~/Applications & all cached in-app update zips/scripts so zero disk garbage accumulates
if [ "$TARGET_APP" = "/Applications/MASTERBRAIN.app" ] && [ -d "$HOME/Applications/MASTERBRAIN.app" ]; then
  rm -rf "$HOME/Applications/MASTERBRAIN.app" 2>/dev/null || true
fi
rm -rf "$HOME/.jetlite/updates/"* "${TARGET_APP}.new" "/tmp/masterbrain-update.log" 2>/dev/null || true

BUILD_INFO=""
META_FILE="${TARGET_APP}/Contents/Resources/build-meta.json"
if [ -f "$META_FILE" ] && command -v python3 >/dev/null 2>&1; then
  BUILD_INFO="$(python3 -c "import json; d=json.load(open('${META_FILE}')); print(f\"v{d.get('version','latest')} · commit {d.get('commit','')} · {d.get('buildTimeISO','')}\")" 2>/dev/null || true)"
fi

echo "==> [4/4] 安装完成：${TARGET_APP}"
[ -n "$BUILD_INFO" ] && echo "    ✓ 当前版本: ${BUILD_INFO}"
echo "    ✓ 已自动清理安装包、解压临时文件与旧更新缓存（零磁盘垃圾残留）"
echo "    ✓ 用户配置、Maven、数据库、AI 密钥与已打开工程状态 (~/.jetlite) 已 100% 保留"

# Anonymous deduplicated install counter ping (non-blocking, max 3s timeout, zero PII)
HW_UUID="$(ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | awk -F'"' '/IOPlatformUUID/{print $4; exit}' || true)"
ANON_ID=""
if [ -n "$HW_UUID" ] && command -v shasum >/dev/null 2>&1; then
  ANON_ID="mac-$(printf '%s' "$HW_UUID" | shasum -a 256 | awk '{print substr($1,1,24)}')"
fi
curl -fsSL --max-time 3 -X POST "${PORTAL_BASE}/api/stats" \
  -H "Content-Type: application/json" \
  -d "{\"platform\":\"${PKG_KEY}\",\"clientId\":\"${ANON_ID}\",\"source\":\"install-sh\"}" >/dev/null 2>&1 || true

echo "    ✓ 正在启动全新 MASTERBRAIN..."
open -n "$TARGET_APP"
