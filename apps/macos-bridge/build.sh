#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${1:-$DIR/build}"
APP_DIR="$OUT_DIR/Orbe AI.app"
DMG_PATH="$OUT_DIR/Orbe-AI-macOS.dmg"
SIGN_ID="${APPLE_SIGNING_IDENTITY:--}"

rm -rf "$OUT_DIR"
mkdir -p "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources"

SDK="$(xcrun --show-sdk-path --sdk macosx)"

echo "Compiling x86_64..."
swiftc -O \
  -target x86_64-apple-macosx13.0 \
  -sdk "$SDK" \
  -framework Cocoa -framework WebKit -framework Security \
  "$DIR/OrbeAI.swift" \
  -o "$OUT_DIR/OrbeAI-x86_64"

echo "Compiling arm64..."
swiftc -O \
  -target arm64-apple-macosx13.0 \
  -sdk "$SDK" \
  -framework Cocoa -framework WebKit -framework Security \
  "$DIR/OrbeAI.swift" \
  -o "$OUT_DIR/OrbeAI-arm64"

echo "Creating Universal Mach-O binary..."
lipo -create "$OUT_DIR/OrbeAI-x86_64" "$OUT_DIR/OrbeAI-arm64" -output "$APP_DIR/Contents/MacOS/OrbeAI"
rm -f "$OUT_DIR/OrbeAI-x86_64" "$OUT_DIR/OrbeAI-arm64"

cp "$DIR/Info.plist" "$APP_DIR/Contents/Info.plist"
cp "$DIR/AppIcon.icns" "$APP_DIR/Contents/Resources/AppIcon.icns"

echo "Signing with Hardened Runtime + Entitlements (identity: $SIGN_ID)..."
if [[ "$SIGN_ID" == "-" ]]; then
  codesign --force --deep --options runtime --entitlements "$DIR/OrbeAI.entitlements" --sign - "$APP_DIR"
else
  codesign --force --deep --timestamp --options runtime --entitlements "$DIR/OrbeAI.entitlements" --sign "$SIGN_ID" "$APP_DIR"
fi

codesign --verify --deep --strict --verbose=2 "$APP_DIR"
file "$APP_DIR/Contents/MacOS/OrbeAI"

DMG_STAGE="$OUT_DIR/dmg-stage"
mkdir -p "$DMG_STAGE"
cp -R "$APP_DIR" "$DMG_STAGE/Orbe AI.app"
ln -s /Applications "$DMG_STAGE/Applications"

hdiutil create -volname "Orbe AI" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_PATH"
rm -rf "$DMG_STAGE"

if [[ "$SIGN_ID" != "-" ]]; then
  codesign --force --timestamp --sign "$SIGN_ID" "$DMG_PATH"
  if [[ -n "${APPLE_NOTARY_PROFILE:-}" ]]; then
    echo "Notarizing DMG via xcrun notarytool (profile: $APPLE_NOTARY_PROFILE)..."
    xcrun notarytool submit "$DMG_PATH" --keychain-profile "$APPLE_NOTARY_PROFILE" --wait
    xcrun stapler staple "$DMG_PATH"
  fi
fi

ls -lh "$DMG_PATH"
