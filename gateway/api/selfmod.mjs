import crypto from "node:crypto";
import { corsHeaders, requireSession } from "../lib/auth.mjs";
import { COMBOS, PROVIDERS, getEffectiveRouter, getProxyOverrides, saveProxyOverrides } from "../lib/router.mjs";
import { getBlobSdk, getConversation, newConversationId, sanitizeId, saveConversation, useBlob } from "../lib/store.mjs";

const STATE_KEY = "selfmod/state.json";
const BACKUP_PREFIX = "selfmod/backups/";
const RELEASE_INDEX_KEY = "releases/index.html";
const GITHUB_REPO = "kyka09/orbeai";
const GITHUB_RAW_INDEX = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/web/index.html`;
const WEB_RELEASE_CUTOFF_MS = Date.parse("2026-12-29T02:00:00.000Z");

function emptyState() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    autoApply: false,
    customSystemPrompt: "",
    extensions: [],
    customModels: [],
    customProviders: {},
    history: []
  };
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

async function getBlobEntry(pathname) {
  if (!useBlob()) return null;
  const blob = await getBlobSdk();
  const { blobs } = await blob.list({ prefix: pathname, limit: 20 });
  return blobs.find((b) => b.pathname === pathname) || null;
}

async function readBlobText(pathname) {
  const entry = await getBlobEntry(pathname);
  if (!entry) return null;
  const blob = await getBlobSdk();
  if (typeof blob.get === "function") {
    try {
      const r = await blob.get(entry.pathname, { access: "private" });
      if (r?.stream) return (await readStreamBuffer(r.stream)).toString("utf8");
    } catch {}
    try {
      const r = await blob.get(entry.pathname, { access: "public" });
      if (r?.stream) return (await readStreamBuffer(r.stream)).toString("utf8");
    } catch {}
  }
  const headers = {};
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    headers.Authorization = `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}`;
  }
  const res = await fetch(entry.url, { headers });
  if (!res.ok) return null;
  return await res.text();
}

async function writeBlobText(pathname, text, contentType = "application/json; charset=utf-8") {
  if (!useBlob()) throw new Error("Vercel Blob non configuré");
  const blob = await getBlobSdk();
  await blob.put(pathname, Buffer.from(text, "utf8"), {
    access: "private",
    allowOverwrite: true,
    contentType
  });
}

async function loadState() {
  try {
    const raw = await readBlobText(STATE_KEY);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw);
    return {
      ...emptyState(),
      ...parsed,
      extensions: Array.isArray(parsed.extensions) ? parsed.extensions : [],
      customModels: Array.isArray(parsed.customModels) ? parsed.customModels : [],
      customProviders: parsed.customProviders && typeof parsed.customProviders === "object" ? parsed.customProviders : {},
      history: Array.isArray(parsed.history) ? parsed.history : []
    };
  } catch {
    return emptyState();
  }
}

async function saveState(state) {
  state.updatedAt = new Date().toISOString();
  state.history = (state.history || []).slice(0, 60);
  await writeBlobText(STATE_KEY, JSON.stringify(state, null, 2));
}

function sanitizeSlug(v, fallback = "mod") {
  const s = String(v || "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return s || `${fallback}-${crypto.randomBytes(3).toString("hex")}`;
}

function publicState(state) {
  const safeProviders = {};
  for (const [id, p] of Object.entries(state.customProviders || {})) {
    safeProviders[id] = {
      id,
      label: p.label || id,
      url: p.url,
      env: p.env || null,
      hasApiKey: Boolean(p.apiKey || (p.env && process.env[p.env])),
      defaultModel: p.defaultModel || "",
      addedAt: p.addedAt || null
    };
  }
  return {
    version: state.version,
    updatedAt: state.updatedAt,
    autoApply: Boolean(state.autoApply),
    customSystemPrompt: state.customSystemPrompt || "",
    extensions: state.extensions || [],
    customModels: state.customModels || [],
    customProviders: safeProviders,
    history: (state.history || []).slice(0, 30)
  };
}

async function listBackups() {
  if (!useBlob()) return [];
  try {
    const blob = await getBlobSdk();
    const { blobs } = await blob.list({ prefix: BACKUP_PREFIX, limit: 30 });
    return blobs
      .map((b) => ({
        id: b.pathname.slice(BACKUP_PREFIX.length),
        pathname: b.pathname,
        size: b.size,
        uploadedAt: b.uploadedAt
      }))
      .sort((a, b) => Date.parse(b.uploadedAt || 0) - Date.parse(a.uploadedAt || 0))
      .slice(0, 15);
  } catch {
    return [];
  }
}

async function loadCurrentIndexHtml() {
  const entry = await getBlobEntry(RELEASE_INDEX_KEY);
  const blobTs = entry?.uploadedAt ? Date.parse(entry.uploadedAt) : 0;
  if (entry && blobTs > WEB_RELEASE_CUTOFF_MS) {
    const txt = await readBlobText(RELEASE_INDEX_KEY);
    if (txt) return { html: txt, source: "blob" };
  }
  const res = await fetch(GITHUB_RAW_INDEX, { headers: { "User-Agent": "orbe-gateway" } });
  if (res.ok) {
    return { html: await res.text(), source: "github" };
  }
  const fallback = await readBlobText(RELEASE_INDEX_KEY);
  if (fallback) return { html: fallback, source: "blob-fallback" };
  throw new Error("Impossible de charger le code source index.html");
}

async function syncIndexToGithubIfConfigured(html, commitMessage) {
  const token = process.env.GITHUB_TOKEN || process.env.ORBE_GITHUB_TOKEN;
  if (!token) return { synced: false, reason: "GITHUB_TOKEN non configuré" };
  try {
    const metaRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/contents/web/index.html?ref=main`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "orbe-gateway"
      }
    });
    if (!metaRes.ok) return { synced: false, reason: `GitHub GET ${metaRes.status}` };
    const meta = await metaRes.json();
    const putRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/contents/web/index.html`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "orbe-gateway"
      },
      body: JSON.stringify({
        message: commitMessage || "selfmod: update web/index.html from Orbe AI",
        branch: "main",
        sha: meta.sha,
        content: Buffer.from(html, "utf8").toString("base64")
      })
    });
    if (!putRes.ok) return { synced: false, reason: `GitHub PUT ${putRes.status}` };
    const putData = await putRes.json();
    return { synced: true, sha: putData?.commit?.sha || null };
  } catch (e) {
    return { synced: false, reason: String(e?.message || e) };
  }
}

async function resolveProviderConfig(providerId, state) {
  const id = String(providerId || "").toLowerCase().trim();
  const custom = state.customProviders?.[id];
  if (custom?.url) {
    const key = custom.apiKey || (custom.env ? process.env[custom.env] : "") || "";
    return { id, url: custom.url, apiKey: key, headers: custom.headers || {} };
  }
  const eff = await getEffectiveRouter().catch(() => ({ providers: PROVIDERS }));
  const built = eff?.providers?.[id] || PROVIDERS[id];
  if (built?.url) {
    const key = built.apiKey || (built.env ? process.env[built.env] : "") || "";
    return { id, url: built.url, apiKey: key, headers: {} };
  }
  return null;
}

async function handleCustomChat(request, body, state) {
  const headers = corsHeaders(request);
  const modelKey = String(body?.model || "").trim();
  const customModel = (state.customModels || []).find(
    (m) => m.id === modelKey || `custom:${m.id}` === modelKey
  );
  if (!customModel) {
    return Response.json({ error: `Modèle personnalisé introuvable : ${modelKey}` }, { status: 404, headers });
  }
  const prov = await resolveProviderConfig(customModel.provider, state);
  if (!prov) {
    return Response.json({ error: `Fournisseur introuvable : ${customModel.provider}` }, { status: 400, headers });
  }

  const rawMsgs = Array.isArray(body?.messages) ? body.messages : [];
  if (!rawMsgs.length) {
    return Response.json({ error: "messages requis" }, { status: 400, headers });
  }

  const sysParts = [];
  if (state.customSystemPrompt) sysParts.push(state.customSystemPrompt);
  const messages = sysParts.length
    ? [{ role: "system", content: sysParts.join("\n\n") }, ...rawMsgs]
    : rawMsgs;

  const upHeaders = {
    "Content-Type": "application/json",
    ...(prov.headers || {})
  };
  if (prov.apiKey) upHeaders.Authorization = `Bearer ${prov.apiKey}`;
  if (prov.id === "openrouter") {
    upHeaders["HTTP-Referer"] = "https://orbeai-pro.vercel.app";
    upHeaders["X-Title"] = "Orbe AI";
  }

  const upBody = {
    model: customModel.modelId,
    messages,
    stream: true,
    temperature: typeof body.temperature === "number" ? body.temperature : 0.7,
    max_tokens: typeof body.max_tokens === "number" ? body.max_tokens : 4096
  };

  const upstream = await fetch(prov.url, {
    method: "POST",
    headers: upHeaders,
    body: JSON.stringify(upBody),
    signal: request.signal
  });

  if (!upstream.ok || !upstream.body) {
    const errText = await upstream.text().catch(() => "");
    return Response.json(
      { error: `Erreur fournisseur ${prov.id} (HTTP ${upstream.status}) : ${errText.slice(0, 300)}` },
      { status: 502, headers }
    );
  }

  const temporary = Boolean(body.temporary);
  const reqConvId = sanitizeId(body.conversationId);
  const convId = temporary ? null : (reqConvId || newConversationId());
  const firstUser = rawMsgs.find((m) => m.role === "user");
  const titleText = typeof firstUser?.content === "string" ? firstUser.content : "Nouvelle discussion";
  const derivedTitle = titleText.trim().slice(0, 56) || "Nouvelle discussion";

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      send({
        type: "meta",
        conversationId: convId,
        combo: customModel.label || customModel.id,
        provider: `${prov.id}/${customModel.modelId}`
      });

      let fullText = "";
      let fullThinking = "";
      let buf = "";
      const reader = upstream.body.getReader();

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() || "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const raw = trimmed.slice(5).trim();
            if (!raw || raw === "[DONE]") continue;
            try {
              const chunk = JSON.parse(raw);
              const delta = chunk?.choices?.[0]?.delta;
              if (!delta) continue;
              const r = delta.reasoning_content || delta.reasoning;
              if (r) {
                fullThinking += r;
                send({ type: "thinking", delta: r, model: customModel.modelId });
              }
              if (delta.content) {
                fullText += delta.content;
                send({ type: "delta", content: delta.content });
              }
            } catch {}
          }
        }

        let saved = false;
        let finalTitle = derivedTitle;
        if (!temporary && convId) {
          try {
            const existing = reqConvId ? await getConversation(reqConvId) : null;
            finalTitle = existing?.title && existing.title !== "Nouvelle discussion" ? existing.title : derivedTitle;
            const persistMsgs = [
              ...rawMsgs.filter((m) => m.role !== "system"),
              {
                role: "assistant",
                content: fullText,
                ...(fullThinking ? { thinking: fullThinking } : {}),
                meta: `${customModel.label || customModel.id} → ${prov.id}/${customModel.modelId}`
              }
            ];
            await saveConversation({
              id: convId,
              title: finalTitle,
              model: `custom:${customModel.id}`,
              pinned: Boolean(existing?.pinned),
              ...(body.projectId ? { projectId: String(body.projectId).slice(0, 64) } : existing?.projectId ? { projectId: existing.projectId } : {}),
              messages: persistMsgs
            });
            saved = true;
          } catch {}
        }

        send({
          type: "done",
          conversationId: convId,
          title: finalTitle,
          combo: customModel.label || customModel.id,
          model: `${prov.id}/${customModel.modelId}`,
          saved
        });
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      } catch (e) {
        send({ type: "error", message: String(e?.message || e) });
      } finally {
        controller.close();
      }
    }
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...headers,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache"
    }
  });
}

export async function OPTIONS(request) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

export async function GET(request) {
  const headers = corsHeaders(request);
  const session = requireSession(request);
  if (!session.ok) {
    return Response.json({ error: session.error }, { status: 401, headers });
  }
  const [state, backups, eff] = await Promise.all([
    loadState(),
    listBackups(),
    getEffectiveRouter().catch(() => ({ providers: PROVIDERS, combos: COMBOS }))
  ]);

  const builtinProviders = Object.entries(eff?.providers || PROVIDERS).map(([id, cfg]) => ({
    id,
    url: cfg.url,
    active: Boolean(cfg.apiKey || !cfg.env || process.env[cfg.env])
  }));

  return Response.json(
    {
      ok: true,
      state: publicState(state),
      backups,
      builtinProviders,
      builtinCombos: Object.keys(eff?.combos || COMBOS),
      githubSyncConfigured: Boolean(process.env.GITHUB_TOKEN || process.env.ORBE_GITHUB_TOKEN)
    },
    { status: 200, headers: { ...headers, "Cache-Control": "no-store" } }
  );
}

export async function POST(request) {
  const headers = corsHeaders(request);
  const session = requireSession(request);
  if (!session.ok) {
    return Response.json({ error: session.error }, { status: 401, headers });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Corps JSON invalide" }, { status: 400, headers });
  }

  const action = String(body?.action || "").trim();
  const state = await loadState();

  if (action === "custom_chat") {
    return handleCustomChat(request, body, state);
  }

  if (action === "set_options") {
    if (typeof body.autoApply === "boolean") state.autoApply = body.autoApply;
    await saveState(state);
    return Response.json({ ok: true, state: publicState(state) }, { status: 200, headers });
  }

  if (action === "list_mods") {
    const backups = await listBackups();
    return Response.json({ ok: true, state: publicState(state), backups }, { status: 200, headers });
  }

  if (action === "add_extension" || action === "update_extension") {
    const id = sanitizeSlug(body.id || body.name, "ext");
    const name = String(body.name || id).trim().slice(0, 80);
    const description = String(body.description || "").trim().slice(0, 280);
    const css = typeof body.css === "string" ? body.css.slice(0, 40_000) : "";
    const js = typeof body.js === "string" ? body.js.slice(0, 60_000) : "";
    if (!css && !js) {
      return Response.json({ error: "L'extension doit contenir du CSS ou du JS" }, { status: 400, headers });
    }
    const existingIdx = state.extensions.findIndex((e) => e.id === id);
    const ext = {
      id,
      name,
      description,
      css,
      js,
      enabled: body.enabled !== false,
      updatedAt: new Date().toISOString()
    };
    if (existingIdx >= 0) state.extensions[existingIdx] = ext;
    else state.extensions.push(ext);
    const summary = `Extension « ${name} » (${id}) ${existingIdx >= 0 ? "mise à jour" : "ajoutée"}`;
    state.history.unshift({ id: crypto.randomUUID(), action, summary, at: ext.updatedAt });
    await saveState(state);
    return Response.json({ ok: true, applied: { action, id, summary, extension: ext }, state: publicState(state) }, { status: 200, headers });
  }

  if (action === "toggle_extension") {
    const id = String(body.id || "").trim();
    const ext = state.extensions.find((e) => e.id === id);
    if (!ext) return Response.json({ error: "Extension introuvable" }, { status: 404, headers });
    ext.enabled = typeof body.enabled === "boolean" ? body.enabled : !ext.enabled;
    ext.updatedAt = new Date().toISOString();
    await saveState(state);
    return Response.json({ ok: true, state: publicState(state) }, { status: 200, headers });
  }

  if (action === "remove_extension") {
    const id = String(body.id || "").trim();
    const before = state.extensions.length;
    state.extensions = state.extensions.filter((e) => e.id !== id);
    if (state.extensions.length === before) {
      return Response.json({ error: "Extension introuvable" }, { status: 404, headers });
    }
    const summary = `Extension « ${id} » supprimée`;
    state.history.unshift({ id: crypto.randomUUID(), action, summary, at: new Date().toISOString() });
    await saveState(state);
    return Response.json({ ok: true, applied: { action, id, summary }, state: publicState(state) }, { status: 200, headers });
  }

  if (action === "add_provider") {
    const id = sanitizeSlug(body.id || body.label, "provider");
    const url = String(body.url || "").trim();
    if (!/^https?:\/\/.+/i.test(url)) {
      return Response.json({ error: "URL de fournisseur invalide (https://...)" }, { status: 400, headers });
    }
    const provEntry = {
      id,
      label: String(body.label || id).trim().slice(0, 60),
      url,
      apiKey: typeof body.apiKey === "string" ? body.apiKey.trim() : "",
      env: typeof body.env === "string" && body.env.trim() ? body.env.trim() : null,
      defaultModel: String(body.defaultModel || "").trim(),
      addedAt: new Date().toISOString()
    };
    state.customProviders[id] = provEntry;

    // Also mirror into proxy-overrides so router.mjs knows about it
    try {
      const ov = (await getProxyOverrides()) || {};
      ov.providers = { ...(ov.providers || {}), [id]: { url: provEntry.url, env: provEntry.env, ...(provEntry.apiKey ? { apiKey: provEntry.apiKey } : {}) } };
      await saveProxyOverrides(ov);
    } catch {}

    // If a defaultModel was specified, also add it directly to the model picker
    if (provEntry.defaultModel) {
      const modelSlug = sanitizeSlug(`${id}-${provEntry.defaultModel.split("/").pop()}`, id);
      const idx = state.customModels.findIndex((m) => m.id === modelSlug);
      const entry = {
        id: modelSlug,
        label: String(body.modelLabel || `${provEntry.label} (${provEntry.defaultModel.split("/").pop()})`).slice(0, 64),
        description: `${provEntry.label} · ${provEntry.defaultModel}`,
        provider: id,
        modelId: provEntry.defaultModel,
        addedAt: provEntry.addedAt
      };
      if (idx >= 0) state.customModels[idx] = entry;
      else state.customModels.push(entry);
    }

    const summary = `Fournisseur « ${provEntry.label} » (${id}) configuré`;
    state.history.unshift({ id: crypto.randomUUID(), action, summary, at: provEntry.addedAt });
    await saveState(state);
    return Response.json({ ok: true, applied: { action, id, summary }, state: publicState(state) }, { status: 200, headers });
  }

  if (action === "remove_provider") {
    const id = String(body.id || "").trim();
    delete state.customProviders[id];
    state.customModels = state.customModels.filter((m) => m.provider !== id);
    const summary = `Fournisseur « ${id} » supprimé`;
    state.history.unshift({ id: crypto.randomUUID(), action, summary, at: new Date().toISOString() });
    await saveState(state);
    return Response.json({ ok: true, applied: { action, id, summary }, state: publicState(state) }, { status: 200, headers });
  }

  if (action === "add_model") {
    const provider = String(body.provider || "").toLowerCase().trim();
    const modelId = String(body.modelId || body.model || "").trim();
    if (!provider || !modelId) {
      return Response.json({ error: "provider et modelId sont requis" }, { status: 400, headers });
    }
    const provCheck = await resolveProviderConfig(provider, state);
    if (!provCheck) {
      return Response.json({ error: `Fournisseur inconnu : ${provider}. Ajoute-le d'abord avec add_provider.` }, { status: 400, headers });
    }
    const id = sanitizeSlug(body.id || modelId.split("/").pop(), "model");
    const label = String(body.label || modelId.split("/").pop()).trim().slice(0, 64);
    const description = String(body.description || `${provider} · ${modelId}`).trim().slice(0, 140);
    const entry = {
      id,
      label,
      description,
      provider,
      modelId,
      alsoAddToCombo: body.alsoAddToCombo ? String(body.alsoAddToCombo).trim() : null,
      addedAt: new Date().toISOString()
    };
    const idx = state.customModels.findIndex((m) => m.id === id);
    if (idx >= 0) state.customModels[idx] = entry;
    else state.customModels.push(entry);

    // Optionally also prepend into an existing router combo (e.g., code-free, free-max, vision-free)
    if (entry.alsoAddToCombo && COMBOS[entry.alsoAddToCombo]) {
      try {
        const ov = (await getProxyOverrides()) || {};
        const eff = await getEffectiveRouter();
        const existingList = Array.isArray(eff?.combos?.[entry.alsoAddToCombo])
          ? eff.combos[entry.alsoAddToCombo]
          : COMBOS[entry.alsoAddToCombo];
        const filtered = existingList.filter(([p, m]) => !(p === provider && m === modelId));
        ov.combos = {
          ...(ov.combos || {}),
          [entry.alsoAddToCombo]: body.priority === "last"
            ? [...filtered, [provider, modelId]]
            : [[provider, modelId], ...filtered]
        };
        await saveProxyOverrides(ov);
      } catch {}
    }

    const summary = `Modèle « ${label} » (${provider}/${modelId}) ajouté au sélecteur`;
    state.history.unshift({ id: crypto.randomUUID(), action, summary, at: entry.addedAt });
    await saveState(state);
    return Response.json({ ok: true, applied: { action, id, summary, model: entry }, state: publicState(state) }, { status: 200, headers });
  }

  if (action === "remove_model") {
    const id = String(body.id || "").trim();
    state.customModels = state.customModels.filter((m) => m.id !== id);
    const summary = `Modèle « ${id} » retiré`;
    state.history.unshift({ id: crypto.randomUUID(), action, summary, at: new Date().toISOString() });
    await saveState(state);
    return Response.json({ ok: true, applied: { action, id, summary }, state: publicState(state) }, { status: 200, headers });
  }

  if (action === "update_behavior") {
    const promptText = String(body.systemPrompt ?? body.prompt ?? "").trim().slice(0, 8000);
    if (body.mode === "append" && state.customSystemPrompt && promptText) {
      state.customSystemPrompt = `${state.customSystemPrompt}\n${promptText}`.slice(0, 8000);
    } else {
      state.customSystemPrompt = promptText;
    }
    const summary = body.summary ? String(body.summary).slice(0, 140) : "Comportement système d'Orbe mis à jour";
    state.history.unshift({ id: crypto.randomUUID(), action, summary, at: new Date().toISOString() });
    await saveState(state);
    return Response.json({ ok: true, applied: { action, summary }, state: publicState(state) }, { status: 200, headers });
  }

  if (action === "read_source") {
    const { html, source } = await loadCurrentIndexHtml();
    const lines = html.split("\n");
    const query = String(body.query || "").trim();
    if (query) {
      const qLower = query.toLowerCase();
      const hits = [];
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(qLower)) {
          const from = Math.max(0, i - 3);
          const to = Math.min(lines.length, i + 8);
          hits.push({
            line: i + 1,
            snippet: lines.slice(from, to).map((l, k) => `${from + k + 1}: ${l}`).join("\n")
          });
          if (hits.length >= 8) break;
        }
      }
      return Response.json({ ok: true, source, totalLines: lines.length, query, hits }, { status: 200, headers });
    }
    const startLine = Math.max(1, Number(body.startLine) || 1);
    const endLine = Math.min(lines.length, Math.max(startLine, Number(body.endLine) || startLine + 120));
    const slice = lines.slice(startLine - 1, endLine).map((l, k) => `${startLine + k}: ${l}`).join("\n");
    return Response.json({ ok: true, source, totalLines: lines.length, startLine, endLine, content: slice }, { status: 200, headers });
  }

  if (action === "patch_source") {
    const find = typeof body.find === "string" ? body.find : "";
    const replace = typeof body.replace === "string" ? body.replace : "";
    if (!find) {
      return Response.json({ error: "Le champ 'find' est obligatoire pour patch_source" }, { status: 400, headers });
    }
    const { html } = await loadCurrentIndexHtml();
    if (!html.includes(find)) {
      return Response.json({ error: "Bloc 'find' introuvable dans index.html. Utilise read_source pour vérifier le texte exact." }, { status: 400, headers });
    }
    const nextHtml = body.replaceAll ? html.split(find).join(replace) : html.replace(find, replace);
    if (!nextHtml.includes("<!doctype html>") || !nextHtml.includes("</html>") || !nextHtml.includes("</script>")) {
      return Response.json({ error: "Patch refusé : la structure HTML/script principale serait corrompue" }, { status: 400, headers });
    }

    // Automatic timestamped backup before overwriting live index.html
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupId = `index-${stamp}.html`;
    await writeBlobText(`${BACKUP_PREFIX}${backupId}`, html, "text/html; charset=utf-8");
    await writeBlobText(RELEASE_INDEX_KEY, nextHtml, "text/html; charset=utf-8");

    const summary = String(body.summary || "Code source index.html modifié en direct").slice(0, 140);
    const ghSync = await syncIndexToGithubIfConfigured(nextHtml, `selfmod: ${summary}`);
    state.history.unshift({ id: crypto.randomUUID(), action, summary, backupId, githubSynced: ghSync.synced, at: new Date().toISOString() });
    await saveState(state);

    return Response.json(
      {
        ok: true,
        reloadRequired: true,
        applied: { action, summary, backupId, githubSync: ghSync },
        state: publicState(state)
      },
      { status: 200, headers }
    );
  }

  if (action === "rollback_source") {
    const backups = await listBackups();
    const targetId = String(body.backupId || backups[0]?.id || "").trim();
    if (body.factory === true || !targetId) {
      const res = await fetch(GITHUB_RAW_INDEX, { headers: { "User-Agent": "orbe-gateway" } });
      if (!res.ok) return Response.json({ error: "Impossible de récupérer la version GitHub propre" }, { status: 502, headers });
      const cleanHtml = await res.text();
      await writeBlobText(RELEASE_INDEX_KEY, cleanHtml, "text/html; charset=utf-8");
      const summary = "Code source restauré depuis la version propre GitHub";
      state.history.unshift({ id: crypto.randomUUID(), action, summary, at: new Date().toISOString() });
      await saveState(state);
      return Response.json({ ok: true, reloadRequired: true, applied: { action, summary }, state: publicState(state) }, { status: 200, headers });
    }
    const backupHtml = await readBlobText(`${BACKUP_PREFIX}${targetId}`);
    if (!backupHtml) return Response.json({ error: `Sauvegarde introuvable : ${targetId}` }, { status: 404, headers });
    await writeBlobText(RELEASE_INDEX_KEY, backupHtml, "text/html; charset=utf-8");
    const summary = `Code source restauré depuis la sauvegarde ${targetId}`;
    state.history.unshift({ id: crypto.randomUUID(), action, summary, at: new Date().toISOString() });
    await saveState(state);
    return Response.json({ ok: true, reloadRequired: true, applied: { action, summary }, state: publicState(state) }, { status: 200, headers });
  }

  if (action === "reset_all") {
    const fresh = emptyState();
    await saveState(fresh);
    return Response.json({ ok: true, applied: { action, summary: "Toutes les auto-modifications réinitialisées" }, state: publicState(fresh) }, { status: 200, headers });
  }

  return Response.json({ error: `Action inconnue : ${action}` }, { status: 400, headers });
}
