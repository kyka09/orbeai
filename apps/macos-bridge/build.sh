#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${1:-$DIR/build}"
APP_DIR="$OUT_DIR/Orbe AI.app"
DMG_PATH="$OUT_DIR/Orbe-AI-macOS.dmg"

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

codesign --force --deep --sign - "$APP_DIR"
file "$APP_DIR/Contents/MacOS/OrbeAI"

DMG_STAGE="$OUT_DIR/dmg-stage"
mkdir -p "$DMG_STAGE"
cp -R "$APP_DIR" "$DMG_STAGE/Orbe AI.app"
ln -s /Applications "$DMG_STAGE/Applications"

hdiutil create -volname "Orbe AI" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_PATH"
rm -rf "$DMG_STAGE"
ls -lh "$DMG_PATH"
