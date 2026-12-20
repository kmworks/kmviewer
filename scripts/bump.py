#!/usr/bin/env python3
"""Bumps `version` (semver) and increments `build` in nsh.json."""

import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "nsh.json"


def bump(version: str, part: str) -> str:
    match = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", version)
    if not match:
        raise SystemExit(f"nsh.json version {version!r} is not MAJOR.MINOR.PATCH")
    major, minor, patch = (int(g) for g in match.groups())
    if part == "major":
        return f"{major + 1}.0.0"
    if part == "minor":
        return f"{major}.{minor + 1}.0"
    if part == "patch":
        return f"{major}.{minor}.{patch + 1}"
    raise SystemExit(f"unknown bump part {part!r}; use patch, minor or major")


def main() -> None:
    part = sys.argv[1] if len(sys.argv) > 1 else "patch"
    data = json.loads(MANIFEST.read_text(encoding="utf-8"))
    old_version = data["version"]
    old_build = int(data.get("build", 0))
    new_version = bump(old_version, part)
    data["version"] = new_version
    data["build"] = old_build + 1
    MANIFEST.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"version {old_version} -> {new_version} (build {old_build} -> {data['build']})")


if __name__ == "__main__":
    main()
