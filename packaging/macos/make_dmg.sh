#!/usr/bin/env bash
# Creates a compressed DMG containing kmviewer.app and an /Applications symlink.
#
# Usage: make_dmg.sh <path/to/kmviewer.app> <output.dmg>
# Optional env:
#   SIGNING_IDENTITY   Developer ID Application identity hash/name to sign the DMG
#   SIGNING_KEYCHAIN   Keychain holding SIGNING_IDENTITY
set -euo pipefail

APP="$1"
DMG="$2"

[ "$(uname -s)" = "Darwin" ] || { printf 'DMG creation requires macOS\n' >&2; exit 1; }
[ -d "$APP" ] || { printf 'app bundle not found: %s\n' "$APP" >&2; exit 1; }

WORK="$(mktemp -d)"
MOUNT="$WORK/mount"
cleanup() {
	hdiutil detach "$MOUNT" -quiet 2>/dev/null || true
	rm -rf "$WORK"
}
trap cleanup EXIT

rm -f "$DMG"
mkdir -p "$MOUNT"
hdiutil create -volname kmviewer -srcfolder "$APP" -format UDRW "$WORK/kmviewer-rw.dmg" -quiet
hdiutil attach "$WORK/kmviewer-rw.dmg" -nobrowse -mountpoint "$MOUNT" -quiet
ln -s /Applications "$MOUNT/Applications"
hdiutil detach "$MOUNT" -quiet
hdiutil convert "$WORK/kmviewer-rw.dmg" -format UDZO -o "$DMG" -quiet

# Verify the image mounts and holds the app and symlink.
hdiutil attach "$DMG" -nobrowse -readonly -mountpoint "$MOUNT" -quiet
[ -d "$MOUNT/$(basename "$APP")" ]
[ -L "$MOUNT/Applications" ]
hdiutil detach "$MOUNT" -quiet

if [ -n "${SIGNING_IDENTITY:-}" ]; then
	args=(--force --timestamp --sign "$SIGNING_IDENTITY")
	if [ -n "${SIGNING_KEYCHAIN:-}" ]; then
		args+=(--keychain "$SIGNING_KEYCHAIN")
	fi
	codesign "${args[@]}" "$DMG"
fi

printf 'Created %s\n' "$DMG"
