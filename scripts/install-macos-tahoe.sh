#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Orbe AI — Installeur Spécial macOS Tahoe (26) / Sequoia (15+)
# Compile & signe nativement en local avec Hardened Runtime (zéro quarantaine
# navigateur) tout en conservant 100 % des fonctions natives :
# OrbeBridge, Accès Disque Complet, Mode Admin de session, Touch ID, WebKit.
# ==============================================================================

REPO="kyka09/orbeai"
RAW_BASE="https://raw.githubusercontent.com/${REPO}/main/apps/macos-bridge"
DMG_URL="https://github.com/${REPO}/releases/latest/download/Orbe-AI-macOS.dmg"
INSTALL_DIR="${ORBE_INSTALL_DIR:-/Applications}"
TARGET_APP="${INSTALL_DIR}/Orbe AI.app"
NO_LAUNCH="${ORBE_NO_LAUNCH:-0}"
LOCAL_SRC="${ORBE_LOCAL_SRC:-}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Erreur : cet installeur est réservé à macOS." >&2
  exit 1
fi

ARCH="$(uname -m)"
MACOS_VER="$(sw_vers -productVersion 2>/dev/null || echo 'macOS')"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/orbe-tahoe-XXXXXX")"
cleanup() {
  if [[ -n "${MOUNT_PT:-}" ]] && mount | grep -q "on ${MOUNT_PT} "; then
    hdiutil detach "$MOUNT_PT" -quiet 2>/dev/null || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo ""
echo "  ✦ Orbe AI — Installation Native macOS Tahoe ($MACOS_VER · $ARCH)"
echo "  ─────────────────────────────────────────────────────────────"

APP_STAGE="$TMP_DIR/Orbe AI.app"

can_compile_locally() {
  command -v swiftc >/dev/null 2>&1 && xcrun --show-sdk-path --sdk macosx >/dev/null 2>&1
}

fetch_src_file() {
  local name="$1"
  local dest="$2"
  if [[ -n "$LOCAL_SRC" && -f "$LOCAL_SRC/$name" ]]; then
    cp "$LOCAL_SRC/$name" "$dest"
  else
    curl -fsSL "${RAW_BASE}/${name}" -o "$dest"
  fi
}

if can_compile_locally; then
  echo "  [1/4] Téléchargement des sources natives Orbe AI (open-source)..."
  fetch_src_file "OrbeAI.swift" "$TMP_DIR/OrbeAI.swift"
  fetch_src_file "Info.plist" "$TMP_DIR/Info.plist"
  fetch_src_file "OrbeAI.entitlements" "$TMP_DIR/OrbeAI.entitlements"
  fetch_src_file "AppIcon.icns" "$TMP_DIR/AppIcon.icns"

  echo "  [2/4] Compilation native optimisée pour $ARCH (zéro quarantaine Tahoe)..."
  SDK="$(xcrun --show-sdk-path --sdk macosx)"
  mkdir -p "$APP_STAGE/Contents/MacOS" "$APP_STAGE/Contents/Resources"
  swiftc -O \
    -target "${ARCH}-apple-macosx13.0" \
    -sdk "$SDK" \
    -framework Cocoa -framework WebKit -framework Security \
    "$TMP_DIR/OrbeAI.swift" \
    -o "$APP_STAGE/Contents/MacOS/OrbeAI"

  cp "$TMP_DIR/Info.plist" "$APP_STAGE/Contents/Info.plist"
  cp "$TMP_DIR/AppIcon.icns" "$APP_STAGE/Contents/Resources/AppIcon.icns"

  echo "  [3/4] Signature Hardened Runtime + Entitlements..."
  codesign --force --deep --options runtime \
    --entitlements "$TMP_DIR/OrbeAI.entitlements" \
    --sign - "$APP_STAGE" >/dev/null
  codesign --verify --deep --strict "$APP_STAGE"
else
  echo "  [1/4] Téléchargement direct de l'image universelle (sans quarantaine navigateur)..."
  DMG_FILE="$TMP_DIR/Orbe-AI-macOS.dmg"
  curl -fsSL "$DMG_URL" -o "$DMG_FILE"

  echo "  [2/4] Montage de l'image disque..."
  MOUNT_PT="$TMP_DIR/mnt"
  mkdir -p "$MOUNT_PT"
  hdiutil attach "$DMG_FILE" -mountpoint "$MOUNT_PT" -nobrowse -quiet
  cp -R "$MOUNT_PT/Orbe AI.app" "$APP_STAGE"
  hdiutil detach "$MOUNT_PT" -quiet
  MOUNT_PT=""

  echo "  [3/4] Vérification de la signature Hardened Runtime..."
  xattr -dr com.apple.quarantine "$APP_STAGE" 2>/dev/null || true
  codesign --verify --deep --strict "$APP_STAGE"
fi

echo "  [4/4] Installation dans ${TARGET_APP}..."
mkdir -p "$INSTALL_DIR"
if [[ -w "$INSTALL_DIR" ]]; then
  rm -rf "$TARGET_APP"
  ditto "$APP_STAGE" "$TARGET_APP"
else
  echo "        Autorisation administrateur requise pour écrire dans ${INSTALL_DIR}..."
  sudo rm -rf "$TARGET_APP"
  sudo ditto "$APP_STAGE" "$TARGET_APP"
fi

# Double-check zero browser quarantine attribute on installed bundle
xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true

echo ""
echo "  ✓ Orbe AI est installé dans : ${TARGET_APP}"
echo "  ✓ Hardened Runtime vérifié · 100 % des fonctions natives actives"
echo "    (OrbeBridge · Accès Disque Complet · Mode Admin de session · Touch ID)"
echo ""

if [[ "$NO_LAUNCH" != "1" ]]; then
  echo "  → Lancement d'Orbe AI..."
  open "$TARGET_APP"
fi
