import { corsHeaders, requireSession } from "../../lib/auth.mjs";
import { getBlobSdk, useBlob } from "../../lib/store.mjs";

const RELEASE_PREFIX = "releases/";
const GITHUB_REPO = "kyka09/orbeai";
const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`;
const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;
const GITHUB_LATEST_DOWNLOAD = `${GITHUB_RELEASES_URL}/latest/download`;
const GITHUB_RAW_BASE = `https://raw.githubusercontent.com/${GITHUB_REPO}/main`;
const GITHUB_RAW_WEB = `${GITHUB_RAW_BASE}/web`;
const WEB_RELEASE_CUTOFF_MS = Date.parse("2026-12-29T02:00:00.000Z");
const APP_VERSION = "2.7.0";
const MAX_INLINE_STREAM_BYTES = 3_800_000;

const ALLOWED_FILES = {
  "Orbe-AI-macOS.dmg": { mime: "application/x-apple-diskimage", download: true, githubFallback: true },
  "Orbe-AI-macOS-SwiftUI.dmg": { mime: "application/x-apple-diskimage", download: true, githubFallback: true },
  "install-macos-tahoe.sh": { mime: "text/x-shellscript; charset=utf-8", download: false, noCache: true, githubRepoPath: "scripts/install-macos-tahoe.sh" },
  "Orbe-AI-Windows.zip": { mime: "application/zip", download: true, githubFallback: true },
  "Orbe-AI-Windows.exe": { mime: "application/vnd.microsoft.portable-executable", download: true, githubFallback: true },
  "Orbe-iOS-SwiftUI.zip": { mime: "application/zip", download: true, githubFallback: true },
  "Orbe-iOS.ipa": { mime: "application/octet-stream", download: true, githubFallback: true },
  "Orbe-Android-Studio.zip": { mime: "application/zip", download: true, githubFallback: true },
  "Orbe-Android.apk": { mime: "application/vnd.android.package-archive", download: true, githubFallback: true },
  "logo.png": { mime: "image/png", download: false },
  "icon.png": { mime: "image/png", download: false },
  "icon-512.png": { mime: "image/png", download: false, githubRawPath: "public/icon-512.png" },
  "icon-maskable-512.png": { mime: "image/png", download: false, githubRawPath: "public/icon-maskable-512.png" },
  "apple-touch-icon.png": { mime: "image/png", download: false },
  "index.html": { mime: "text/html; charset=utf-8", download: false, noCache: true, githubRawPath: "index.html" }
};

let ghAssetsCache = { ts: 0, version: null, files: {} };
const rawAssetCache = new Map();

function extractFile(request) {
  const url = new URL(request.url);
  if (url.pathname === "/" || url.pathname === "") return "index.html";
  return decodeURIComponent(url.pathname.split("/").filter(Boolean).at(-1) || "");
}

async function readStreamBuffer(stream) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return Buffer.from(out);
}

async function fetchGithubRawAsset(relPath, ttlMs, repoRoot = false) {
  const cacheKey = `${repoRoot ? "root:" : "web:"}${relPath}`;
  const now = Date.now();
  const cached = rawAssetCache.get(cacheKey);
  if (cached && now - cached.ts < ttlMs) return cached.buf;
  try {
    const base = repoRoot ? GITHUB_RAW_BASE : GITHUB_RAW_WEB;
    const res = await fetch(`${base}/${relPath}`, {
      headers: { "User-Agent": "orbe-gateway" }
    });
    if (!res.ok) return cached?.buf || null;
    const buf = Buffer.from(await res.arrayBuffer());
    rawAssetCache.set(cacheKey, { ts: now, buf });
    return buf;
  } catch {
    return cached?.buf || null;
  }
}

async function fetchGithubLatestAssets() {
  const now = Date.now();
  if (now - ghAssetsCache.ts < 5 * 60 * 1000 && Object.keys(ghAssetsCache.files).length > 0) {
    return ghAssetsCache;
  }
  try {
    const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
      headers: {
        "Accept": "application/vnd.github+json",
        "User-Agent": "orbe-gateway"
      }
    });
    if (!res.ok) return ghAssetsCache;
    const rel = await res.json();
    const files = {};
    for (const asset of rel.assets || []) {
      if (ALLOWED_FILES[asset.name]) {
        files[asset.name] = {
          size: asset.size,
          uploadedAt: asset.updated_at || rel.published_at,
          downloadUrl: asset.browser_download_url,
          source: "github"
        };
      }
    }
    const tag = String(rel.tag_name || "").replace(/^v/i, "") || null;
    ghAssetsCache = { ts: now, version: tag, files };
  } catch {}
  return ghAssetsCache;
}

async function getBlobMeta(filename) {
  if (!useBlob()) return null;
  const blob = await getBlobSdk();
  const pathname = `${RELEASE_PREFIX}${filename}`;
  const { blobs } = await blob.list({ prefix: pathname, limit: 10 });
  return blobs.find((b) => b.pathname === pathname) || null;
}

async function fetchBlobBuffer(entry) {
  const blob = await getBlobSdk();
  if (typeof blob.get === "function") {
    try {
      const r = await blob.get(entry.pathname, { access: "private" });
      if (r?.stream) return await readStreamBuffer(r.stream);
    } catch {}
    try {
      const r = await blob.get(entry.pathname, { access: "public" });
      if (r?.stream) return await readStreamBuffer(r.stream);
    } catch {}
  }
  const headers = {};
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    headers.Authorization = `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}`;
  }
  const res = await fetch(entry.url, { headers });
  if (!res.ok) throw new Error(`Blob fetch HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function buildMobileConfigXml(iconBase64, origin) {
  const safeOrigin = origin.replace(/\/+$/, "") + "/";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>FullScreen</key>
      <true/>
      ${iconBase64 ? `<key>Icon</key>\n      <data>${iconBase64}</data>` : ""}
      <key>IgnoreManifestScope</key>
      <false/>
      <key>IsRemovable</key>
      <true/>
      <key>Label</key>
      <string>Orbe</string>
      <key>PayloadDescription</key>
      <string>Installe Orbe sur l'écran d'accueil de votre iPhone en mode plein écran natif.</string>
      <key>PayloadDisplayName</key>
      <string>Orbe</string>
      <key>PayloadIdentifier</key>
      <string>com.orbeai.ios.webclip</string>
      <key>PayloadType</key>
      <string>com.apple.webClip.managed</string>
      <key>PayloadUUID</key>
      <string>6A7D1E42-9F80-4F2B-A3C8-1D2E9B7C4410</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>Precomposed</key>
      <true/>
      <key>URL</key>
      <string>${safeOrigin}</string>
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>Application Orbe AI (WebClip plein écran) pour iOS et iPadOS.</string>
  <key>PayloadDisplayName</key>
  <string>Orbe AI pour iPhone</string>
  <key>PayloadIdentifier</key>
  <string>com.orbeai.ios.profile</string>
  <key>PayloadOrganization</key>
  <string>Orbe AI</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>E2B8F911-3C14-4C9A-82F1-0E8B3219C774</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>
`;
}

async function handleGetOrHead(request, isHead) {
  const file = extractFile(request);
  const baseHeaders = corsHeaders(request);

  if (file === "index") {
    const files = {};
    if (useBlob()) {
      try {
        const blob = await getBlobSdk();
        const { blobs } = await blob.list({ prefix: RELEASE_PREFIX, limit: 100 });
        for (const b of blobs) {
          const name = b.pathname.slice(RELEASE_PREFIX.length);
          if (ALLOWED_FILES[name]) {
            files[name] = { size: b.size, uploadedAt: b.uploadedAt, source: "blob" };
          }
        }
      } catch {}
    }

    const gh = await fetchGithubLatestAssets();
    for (const [name, info] of Object.entries(gh.files || {})) {
      const existing = files[name];
      const ghTs = info.uploadedAt ? Date.parse(info.uploadedAt) : 0;
      const blobTs = existing?.uploadedAt ? Date.parse(existing.uploadedAt) : 0;
      if (!existing || existing.size > MAX_INLINE_STREAM_BYTES || ghTs >= blobTs) {
        files[name] = info;
      } else {
        files[name].githubUrl = info.downloadUrl;
      }
    }

    const payload = JSON.stringify({
      version: gh.version || APP_VERSION,
      githubRepo: GITHUB_REPO_URL,
      githubReleases: GITHUB_RELEASES_URL,
      githubLatestDownload: GITHUB_LATEST_DOWNLOAD,
      files
    });
    const len = Buffer.byteLength(payload, "utf8");
    return new Response(isHead ? null : payload, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": String(len),
        "Cache-Control": "public, max-age=60"
      }
    });
  }

  if (file === "orbe-ios.mobileconfig") {
    let iconB64 = "";
    try {
      const iconMeta = (await getBlobMeta("apple-touch-icon.png")) || (await getBlobMeta("icon.png"));
      if (iconMeta) {
        const buf = await fetchBlobBuffer(iconMeta);
        iconB64 = buf.toString("base64");
      }
    } catch {}
    const origin = new URL(request.url).origin;
    const xml = buildMobileConfigXml(iconB64, origin);
    const len = Buffer.byteLength(xml, "utf8");
    return new Response(isHead ? null : xml, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Type": "application/x-apple-aspen-config; charset=utf-8",
        "Content-Disposition": 'inline; filename="Orbe-iOS.mobileconfig"',
        "Content-Length": String(len),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store"
      }
    });
  }

  const spec = ALLOWED_FILES[file];
  if (!spec) {
    return Response.json(
      { error: "Fichier introuvable" },
      { status: 404, headers: baseHeaders }
    );
  }

  const blobEntry = await getBlobMeta(file);

  // Serve repo-root scripts (e.g. install-macos-tahoe.sh) directly with optional ?download=1
  if (spec.githubRepoPath) {
    const reqUrl = new URL(request.url);
    const asDownload = reqUrl.searchParams.get("download") === "1";
    const rawBuf = await fetchGithubRawAsset(spec.githubRepoPath, 60_000, true);
    if (rawBuf) {
      const respHeaders = {
        ...baseHeaders,
        "Content-Type": spec.mime,
        "Content-Length": String(rawBuf.byteLength),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=300"
      };
      if (asDownload) {
        respHeaders["Content-Disposition"] = `attachment; filename="${file}"`;
      }
      return new Response(isHead ? null : rawBuf, { status: 200, headers: respHeaders });
    }
  }

  // Serve updated web shell (index.html) & 512px PWA icons from kyka09/orbeai unless a newer Blob upload exists
  // ?factory=1 always bypasses Blob index.html as a failsafe recovery mechanism
  if (spec.githubRawPath) {
    const reqUrl = new URL(request.url);
    const forceFactory = file === "index.html" && reqUrl.searchParams.get("factory") === "1";
    const blobTs = blobEntry?.uploadedAt ? Date.parse(blobEntry.uploadedAt) : 0;
    const preferBlob = !forceFactory && Boolean(blobEntry && blobTs > WEB_RELEASE_CUTOFF_MS);
    if (!preferBlob) {
      const ttl = spec.noCache ? 60_000 : 3_600_000;
      const rawBuf = await fetchGithubRawAsset(spec.githubRawPath, ttl);
      if (rawBuf) {
        return new Response(isHead ? null : rawBuf, {
          status: 200,
          headers: {
            ...baseHeaders,
            "Content-Type": spec.mime,
            "Content-Length": String(rawBuf.byteLength),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": forceFactory
              ? "no-store"
              : spec.noCache
                ? "public, max-age=0, s-maxage=60, stale-while-revalidate=300"
                : "public, max-age=3600, s-maxage=86400"
          }
        });
      }
    }
  }

  // For downloadable platform installers/packages, prefer GitHub Releases CDN (supports HEAD, GET, Range,
  // Content-Length and files > 4.5 MB) unless a strictly newer Blob upload exists under MAX_INLINE_STREAM_BYTES
  if (spec.githubFallback) {
    const gh = await fetchGithubLatestAssets();
    const ghAsset = gh.files?.[file];
    const ghTs = ghAsset?.uploadedAt ? Date.parse(ghAsset.uploadedAt) : 0;
    const blobTs = blobEntry?.uploadedAt ? Date.parse(blobEntry.uploadedAt) : 0;
    const useBlobDirect = Boolean(
      blobEntry &&
      blobEntry.size <= MAX_INLINE_STREAM_BYTES &&
      (!ghAsset || blobTs > ghTs)
    );
    if (!useBlobDirect) {
      const targetUrl = ghAsset?.downloadUrl || `${GITHUB_LATEST_DOWNLOAD}/${encodeURIComponent(file)}`;
      return new Response(null, {
        status: 302,
        headers: {
          ...baseHeaders,
          "Location": targetUrl,
          "Cache-Control": "public, max-age=60"
        }
      });
    }
  }

  if (!blobEntry) {
    return Response.json(
      { error: "Fichier non publié" },
      { status: 404, headers: baseHeaders }
    );
  }

  const headers = {
    ...baseHeaders,
    "Content-Type": spec.mime,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": spec.noCache ? "no-cache" : spec.download ? "public, max-age=300" : "public, max-age=3600"
  };
  if (spec.download) {
    headers["Content-Disposition"] = `attachment; filename="${file}"`;
  }
  if (typeof blobEntry.size === "number") {
    headers["Content-Length"] = String(blobEntry.size);
  }

  if (isHead) {
    return new Response(null, { status: 200, headers });
  }

  const buf = await fetchBlobBuffer(blobEntry);
  headers["Content-Length"] = String(buf.byteLength);
  return new Response(buf, { status: 200, headers });
}

export async function OPTIONS(request) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

export async function HEAD(request) {
  return handleGetOrHead(request, true);
}

export async function GET(request) {
  return handleGetOrHead(request, false);
}

export async function POST(request) {
  const session = requireSession(request);
  if (!session.ok) {
    return Response.json({ error: session.error }, { status: 401, headers: corsHeaders(request) });
  }
  const file = extractFile(request);
  const spec = ALLOWED_FILES[file];
  if (!spec) {
    return Response.json({ error: "Nom de fichier non autorisé" }, { status: 400, headers: corsHeaders(request) });
  }
  if (!useBlob()) {
    return Response.json({ error: "Vercel Blob non configuré" }, { status: 500, headers: corsHeaders(request) });
  }
  const body = Buffer.from(await request.arrayBuffer());
  if (body.byteLength === 0) {
    return Response.json({ error: "Corps vide" }, { status: 400, headers: corsHeaders(request) });
  }
  const blob = await getBlobSdk();
  const res = await blob.put(`${RELEASE_PREFIX}${file}`, body, {
    access: "private",
    allowOverwrite: true,
    contentType: spec.mime
  });
  return Response.json(
    { ok: true, file, size: body.byteLength, pathname: res.pathname },
    { status: 200, headers: corsHeaders(request) }
  );
}
