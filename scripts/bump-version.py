#!/usr/bin/env python3
"""
MASTERBRAIN Single-Source-of-Truth SemVer Manager.

Manages /VERSION and keeps desktop/package.json and frontend/package.json
100% synchronized. Supports automatic patch/minor/major bumps on release.

Usage:
  python3 scripts/bump-version.py --print            # Print current version
  python3 scripts/bump-version.py --sync             # Sync VERSION -> package.json files
  python3 scripts/bump-version.py --bump patch       # 2.1.0 -> 2.1.1 & sync
  python3 scripts/bump-version.py --bump minor       # 2.1.0 -> 2.2.0 & sync
  python3 scripts/bump-version.py --set 2.1.0        # Set explicit version & sync
"""
import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VERSION_FILE = ROOT / "VERSION"
PKG_FILES = [
    ROOT / "desktop" / "package.json",
    ROOT / "frontend" / "package.json",
]

SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")


def read_version() -> str:
    if VERSION_FILE.exists():
        raw = VERSION_FILE.read_text("utf-8").strip().lstrip("vV")
        if SEMVER_RE.match(raw):
            return raw
    for pf in PKG_FILES:
        if pf.exists():
            try:
                v = str(json.loads(pf.read_text("utf-8")).get("version", "")).strip().lstrip("vV")
                if SEMVER_RE.match(v):
                    return v
            except Exception:
                pass
    return "2.1.0"


def bump_semver(ver: str, kind: str) -> str:
    m = SEMVER_RE.match(ver)
    if not m:
        raise ValueError(f"Invalid SemVer: {ver!r}")
    major, minor, patch = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if kind == "major":
        return f"{major + 1}.0.0"
    if kind == "minor":
        return f"{major}.{minor + 1}.0"
    if kind == "patch":
        return f"{major}.{minor}.{patch + 1}"
    raise ValueError(f"Unknown bump kind: {kind!r}")


def sync_version(ver: str) -> None:
    if not SEMVER_RE.match(ver):
        raise ValueError(f"Version must be MAJOR.MINOR.PATCH, got {ver!r}")
    VERSION_FILE.write_text(ver + "\n", encoding="utf-8")
    for pf in PKG_FILES:
        if not pf.exists():
            continue
        data = json.loads(pf.read_text("utf-8"))
        if data.get("version") != ver:
            data["version"] = ver
            pf.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description="MASTERBRAIN SemVer manager")
    parser.add_argument("--print", action="store_true", dest="do_print", help="Print current version")
    parser.add_argument("--sync", action="store_true", help="Sync VERSION into package.json files")
    parser.add_argument("--bump", choices=["patch", "minor", "major"], help="Increment SemVer component and sync")
    parser.add_argument("--set", dest="set_ver", help="Set explicit X.Y.Z version and sync")
    args = parser.parse_args()

    ver = read_version()
    if args.set_ver:
        ver = args.set_ver.strip().lstrip("vV")
        sync_version(ver)
    elif args.bump:
        ver = bump_semver(ver, args.bump)
        sync_version(ver)
    elif args.sync:
        sync_version(ver)

    print(ver)


if __name__ == "__main__":
    main()
