#!/usr/bin/env bash
set -euo pipefail

# Pulls all 23 untruncated source files of the existing Vercel `orbe-gateway`
# deployment into ./gateway/ (preserving the patched download API and PWA files).
# Usage:
#   VERCEL_TOKEN=<token> ./scripts/pull-vercel-gateway.sh

DEPLOYMENT_ID="${DEPLOYMENT_ID:-dpl_FPG96Kivqzq1W3bcZ2xM7g8uSmYQ}"
TEAM_ID="${TEAM_ID:-team_1p7IOnd2PpJkxIUh5D2qWF6a}"

if [ -z "${VERCEL_TOKEN:-}" ]; then
  echo "Erreur : définissez VERCEL_TOKEN (ou lancez 'vercel login' puis utilisez 'vercel api')." >&2
  echo "Exemple : VERCEL_TOKEN=xxx ./scripts/pull-vercel-gateway.sh" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
GATEWAY_DIR="$ROOT_DIR/gateway"

# Files already patched in this repo (will not be overwritten unless FORCE=1)
SKIP_PATHS=(
  "api/downloads/[file].mjs"
  "public/manifest.json"
  "public/sw.js"
  "vercel.json"
  "package.json"
)

python3 - "$DEPLOYMENT_ID" "$TEAM_ID" "$GATEWAY_DIR" "${FORCE:-0}" <<'PY'
import base64, json, os, sys, urllib.request

dep_id, team_id, gateway_dir, force = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4] == "1"
token = os.environ["VERCEL_TOKEN"]
skip = {"api/downloads/[file].mjs", "public/manifest.json", "public/sw.js", "vercel.json", "package.json"}

def api_get(path):
    url = f"https://api.vercel.com{path}"
    sep = "&" if "?" in url else "?"
    url = f"{url}{sep}teamId={team_id}"
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode("utf-8"))

tree = api_get(f"/v6/deployments/{dep_id}/files")

def walk(nodes, prefix=""):
    for node in nodes:
        name = node.get("name", "")
        rel = f"{prefix}/{name}" if prefix else name
        if node.get("type") == "directory":
            walk(node.get("children", []), rel)
        elif node.get("type") == "file" and rel.startswith("src/"):
            yield rel[4:], node["uid"]

count = 0
for rel, uid in walk(tree):
    if not force and rel in skip:
        print(f"[SKIP patched] {rel}")
        continue
    data = api_get(f"/v7/deployments/{dep_id}/files/{uid}")
    raw = base64.b64decode(data["data"])
    dest = os.path.join(gateway_dir, rel)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with open(dest, "wb") as f:
        f.write(raw)
    print(f"[OK] {rel} ({len(raw)} bytes)")
    count += 1

print(f"\nTerminé : {count} fichiers récupérés dans {gateway_dir}")
PY
