#!/usr/bin/env bash
# Builds the Quick Look preview and thumbnail extensions (.appex) with swiftc,
# embeds them in KMViewer.app/Contents/PlugIns, declares comic UTIs on the app
# and re-signs the extensions and the outer bundle.
#
# Usage: embed_quicklook.sh <path/to/KMViewer.app> <signing-identity|-> <arm64|x86_64>
# Optional env:
#   SIGNING_KEYCHAIN     Keychain holding the identity
#   APP_ENTITLEMENTS     Entitlements plist to re-apply to the outer .app
set -euo pipefail

APP="$1"
IDENTITY="${2:--}"
ARCH="${3:-$(uname -m)}"

[ "$(uname -s)" = "Darwin" ] || { printf 'Quick Look embedding requires macOS\n' >&2; exit 1; }
[ -d "$APP" ] || { printf 'app bundle not found: %s\n' "$APP" >&2; exit 1; }

SRC_DIR="$(cd "$(dirname "$0")/quicklook" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

TARGET="${ARCH}-apple-macos14.0"
PLUGINS="$APP/Contents/PlugIns"
mkdir -p "$PLUGINS"

sign() {
	local path="$1"
	shift
	local args=(--force --sign "$IDENTITY")
	if [ "$IDENTITY" != "-" ]; then
		args+=(--options runtime --timestamp)
	fi
	if [ -n "${SIGNING_KEYCHAIN:-}" ]; then
		args+=(--keychain "$SIGNING_KEYCHAIN")
	fi
	codesign "${args[@]}" "$@" "$path"
}

build_appex() {
	local name="$1" plist="$2" main_src="$3"
	local appex="$WORK/${name}.appex"
	mkdir -p "$appex/Contents/MacOS"
	swiftc -O -target "$TARGET" \
		-module-name "$name" \
		-emit-executable -parse-as-library \
		-Xlinker -e -Xlinker _NSExtensionMain \
		-framework AppKit -framework Foundation -framework ExtensionFoundation -framework Quartz \
		-framework QuickLookThumbnailing -framework PDFKit -framework UniformTypeIdentifiers \
		-o "$appex/Contents/MacOS/$name" \
		"$SRC_DIR/ComicArchive.swift" "$SRC_DIR/$main_src"
	cp "$SRC_DIR/$plist" "$appex/Contents/Info.plist"
	sign "$appex" --entitlements "$SRC_DIR/QuickLook.entitlements"
	rm -rf "$PLUGINS/${name}.appex"
	cp -R "$appex" "$PLUGINS/${name}.appex"
}

build_appex KMViewerQuickLookPreview Preview-Info.plist PreviewProvider.swift
build_appex KMViewerQuickLookThumbnail Thumbnail-Info.plist ThumbnailProvider.swift

# Declare CBZ / CBT UTIs so Quick Look can match them even without another
# comic reader installed.
INFO="$APP/Contents/Info.plist"
add_imported_uti() {
	local uti="$1" ext="$2" conforms="$3" desc="$4"
	if /usr/libexec/PlistBuddy -c "Print :UTImportedTypeDeclarations" "$INFO" >/dev/null 2>&1; then
		if /usr/libexec/PlistBuddy -c "Print :UTImportedTypeDeclarations" "$INFO" | grep -q "$uti"; then
			return
		fi
		/usr/libexec/PlistBuddy -c "Add :UTImportedTypeDeclarations: dict" "$INFO"
		local idx
		idx=$(/usr/libexec/PlistBuddy -c "Print :UTImportedTypeDeclarations" "$INFO" | grep -c "UTTypeIdentifier")
	else
		/usr/libexec/PlistBuddy -c "Add :UTImportedTypeDeclarations array" "$INFO"
		/usr/libexec/PlistBuddy -c "Add :UTImportedTypeDeclarations:0 dict" "$INFO"
		idx=0
	fi
	/usr/libexec/PlistBuddy -c "Add :UTImportedTypeDeclarations:${idx}:UTTypeIdentifier string $uti" "$INFO"
	/usr/libexec/PlistBuddy -c "Add :UTImportedTypeDeclarations:${idx}:UTTypeDescription string $desc" "$INFO"
	/usr/libexec/PlistBuddy -c "Add :UTImportedTypeDeclarations:${idx}:UTTypeConformsTo array" "$INFO"
	/usr/libexec/PlistBuddy -c "Add :UTImportedTypeDeclarations:${idx}:UTTypeConformsTo:0 string $conforms" "$INFO"
	/usr/libexec/PlistBuddy -c "Add :UTImportedTypeDeclarations:${idx}:UTTypeConformsTo:1 string public.data" "$INFO"
	/usr/libexec/PlistBuddy -c "Add :UTImportedTypeDeclarations:${idx}:UTTypeTagSpecification dict" "$INFO"
	/usr/libexec/PlistBuddy -c "Add :UTImportedTypeDeclarations:${idx}:UTTypeTagSpecification:public.filename-extension array" "$INFO"
	/usr/libexec/PlistBuddy -c "Add :UTImportedTypeDeclarations:${idx}:UTTypeTagSpecification:public.filename-extension:0 string $ext" "$INFO"
}
add_imported_uti public.cbz-archive cbz public.zip-archive "Comic Book ZIP Archive"
add_imported_uti public.cbt-archive cbt public.tar-archive "Comic Book TAR Archive"

if [ -n "${APP_ENTITLEMENTS:-}" ] && [ -f "$APP_ENTITLEMENTS" ]; then
	sign "$APP" --entitlements "$APP_ENTITLEMENTS"
else
	sign "$APP"
fi
codesign --verify --deep --strict "$APP"
printf 'Embedded Quick Look extensions into %s\n' "$APP"
