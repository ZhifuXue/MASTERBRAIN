#!/usr/bin/env python3
"""
Generate MASTERBRAIN release-manifest.json (with version + buildTimestamp dual-comparison metadata,
SHA-256 checksums, and direct installer URLs) for:
  1. repo root: release-manifest.json (served live via GitHub raw & Vercel rewrite)
  2. Evergreen-8B Vercel portal: portal/evergreen-gateway/masterbrain/manifest.json
  3. Electron packaged build metadata: desktop/build-meta.json
"""
import datetime
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REL_DIR = ROOT / "dist" / "release"
PKG_JSON = ROOT / "desktop" / "package.json"

DRIVE_IDS = {
    "win-x64-setup": ("MASTERBRAIN-Setup-2.0.0-win-x64.exe", "1rRKbrDUPBU59tLBkpO0sM8J-7EyDKra2"),
    "win-x64-portable": ("MASTERBRAIN-2.0.0-win-x64.zip", "1Ve9EO_7lAMqDNCjd0clr9bJT7iQRwGY5"),
    "mac-arm64": ("MASTERBRAIN-2.0.0-mac-arm64.zip", "1NNWR_HqkNJTPrP3pa14nZxY-BcVdjhUj"),
    "mac-x64": ("MASTERBRAIN-2.0.0-mac-x64.zip", "10Yq62q_0nIPeCkO6rY57iYMAOXGTiRcX"),
    "macos-installer-script": ("Install-macOS.command", "14X0eMQqB8dv0GDciDvrLA7Ju6uEFHbP7"),
    "source": ("MASTERBRAIN-2.0.0-source.tar.gz", "1A6xwW2LIU_JmBbQLkWenmbQw2yD3SXQu"),
}


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def main() -> None:
    version = "2.0.0"
    if PKG_JSON.exists():
        try:
            version = json.loads(PKG_JSON.read_text("utf-8")).get("version", version)
        except Exception:
            pass

    ts_env = os.environ.get("MASTERBRAIN_BUILD_TIMESTAMP", "").strip()
    if ts_env.isdigit():
        build_ts = int(ts_env)
    else:
        build_ts = int(datetime.datetime.now(datetime.timezone.utc).timestamp())

    build_iso = datetime.datetime.fromtimestamp(build_ts, tz=datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    commit = ""
    try:
        commit = (
            subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=str(ROOT), stderr=subprocess.DEVNULL)
            .decode("utf-8")
            .strip()
        )
    except Exception:
        pass

    notes = os.environ.get(
        "MASTERBRAIN_RELEASE_NOTES",
        "支持每小时「版本号 + 构建时间戳」双重自动巡检与一键无感热更新；覆盖安装 100% 保留配置、AI 密钥、数据库、插件及已打开工程与未保存编辑标签；内置 WebStorm 实时热预览与 Markdown/Mermaid 离线矢量预览（冷启动内存 <100MB）。",
    )

    prev_pkgs = {}
    root_manifest_path = ROOT / "release-manifest.json"
    if root_manifest_path.exists():
        try:
            prev_pkgs = json.loads(root_manifest_path.read_text("utf-8")).get("packages", {})
        except Exception:
            pass

    packages = {}
    for key, (fname, file_id) in DRIVE_IDS.items():
        fpath = REL_DIR / fname
        prev = prev_pkgs.get(key, {})
        size_bytes = fpath.stat().st_size if fpath.exists() else prev.get("sizeBytes", 0)
        digest = sha256_of(fpath) if fpath.exists() else prev.get("sha256", "")
        packages[key] = {
            "name": fname,
            "fileId": file_id,
            "url": f"https://drive.usercontent.google.com/download?id={file_id}&export=download&confirm=t",
            "portalDownloadUrl": f"https://evergreen-8b.vercel.app/masterbrain/download/{key.replace('win-x64-portable', 'win-zip').replace('win-x64-setup', 'win-setup').replace('macos-installer-script', 'macos-installer')}",
            "driveViewUrl": f"https://drive.google.com/file/d/{file_id}/view",
            "sizeBytes": size_bytes,
            "sha256": digest,
        }

    manifest = {
        "app": "MASTERBRAIN",
        "version": version,
        "buildTimestamp": build_ts,
        "buildTimeISO": build_iso,
        "commit": commit,
        "portalUrl": "https://evergreen-8b.vercel.app/masterbrain",
        "githubUrl": "https://github.com/ZhifuXue/MASTERBRAIN",
        "driveFolderUrl": "https://drive.google.com/drive/folders/1soCTmNIgY80EvV2vxYw6aOB4M3kMSNG7",
        "preserveUserData": True,
        "notes": notes,
        "packages": packages,
    }

    encoded = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    root_manifest_path.write_text(encoded, encoding="utf-8")

    portal_manifest = ROOT / "portal" / "evergreen-gateway" / "masterbrain" / "manifest.json"
    portal_manifest.parent.mkdir(parents=True, exist_ok=True)
    portal_manifest.write_text(encoded, encoding="utf-8")

    if REL_DIR.exists():
        (REL_DIR / "release-manifest.json").write_text(encoded, encoding="utf-8")

    build_meta = {
        "app": "MASTERBRAIN",
        "version": version,
        "buildTimestamp": build_ts,
        "buildTimeISO": build_iso,
        "commit": commit,
        "portalUrl": "https://evergreen-8b.vercel.app/masterbrain",
    }
    (ROOT / "desktop" / "build-meta.json").write_text(
        json.dumps(build_meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Generated MASTERBRAIN manifest: v{version} @ {build_iso} (ts={build_ts})")


if __name__ == "__main__":
    main()
