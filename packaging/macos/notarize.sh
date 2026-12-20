#!/usr/bin/env bash
# Notarizes and staples kmviewer.app with App Store Connect API key credentials.
#
# Usage: notarize.sh <path/to/kmviewer.app>
# Required env: APPLE_API_KEY (PEM contents), APPLE_API_KEY_ID, APPLE_API_ISSUER
set -euo pipefail

APP="$1"
: "${APPLE_API_KEY:?required}"
: "${APPLE_API_KEY_ID:?required}"
: "${APPLE_API_ISSUER:?required}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

printf '%s\n' "$APPLE_API_KEY" >"$WORK/notary.p8"
ditto -c -k --keepParent "$APP" "$WORK/kmviewer.zip"

SUBMIT_LOG="$WORK/notary-submit.log"
if ! xcrun notarytool submit "$WORK/kmviewer.zip" \
	--key "$WORK/notary.p8" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" \
	--wait | tee "$SUBMIT_LOG"; then
	SUBMISSION_ID="$(sed -n 's/^ *id: //p' "$SUBMIT_LOG" | head -n 1)"
	if [ -n "$SUBMISSION_ID" ]; then
		xcrun notarytool log "$SUBMISSION_ID" \
			--key "$WORK/notary.p8" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" || true
	fi
	exit 1
fi

xcrun stapler staple "$APP"
xcrun stapler validate "$APP"
printf 'Notarized and stapled %s\n' "$APP"
