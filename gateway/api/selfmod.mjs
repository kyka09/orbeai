import crypto from "node:crypto";
import { corsHeaders, requireSession } from "../lib/auth.mjs";
import { COMBOS, PROVIDERS, getEffectiveRouter, getProxyOverrides, saveProxyOverrides } from "../lib/router.mjs";
import { getBlobSdk, getConversation, newConversationId, sanitizeId, saveConversation, useBlob } from "../lib/store.mjs";

const STATE_KEY = "selfmod/state.json";
const BACKUP_PREFIX = "selfmod/backups/";
const RELEASE_INDEX_KEY = "releases/index.html";
const CONNECTORS_KEY = "connectors/config.json";
const LAST_SCAFFOLD_KEY = "connectors/last_scaffold.json";
const KNOWLEDGE_KEY = "knowledge/prefs.json";
const GITHUB_REPO = "kyka09/orbeai";
const GITHUB_RAW_INDEX = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/web/index.html`;
const WEB_RELEASE_CUTOFF_MS = Date.parse("2026-12-29T02:00:00.000Z");

const KNOWLEDGE_PACK_CATALOG = [
  {
    id: "cybersecurity",
    icon: "🛡️",
    name: "Cybersécurité, Réseaux & Sécurité Logicielle",
    badge: "Défensif & Pentest autorisé",
    description: "TCP/IP, DNS/TLS/VPN, OWASP Top 10 & API, AppSec, sécurité mémoire/binaire, durcissement Linux/macOS/Windows/Docker, cryptographie appliquée, CTF & MITRE ATT&CK.",
    presets: [
      { label: "Audit OWASP Top 10", prompt: "Fais-moi un cours senior + checklist pratique sur l'OWASP Top 10 (XSS, SQLi, SSRF, IDOR, Auth/JWT) avec exemples vulnérables et correctifs sécurisés." },
      { label: "Architecture Réseau & Firewall", prompt: "Explique en profondeur l'architecture réseau sécurisée : modèle OSI/TCP-IP, VLAN, TLS 1.3, mTLS, WireGuard, pare-feu pf/nftables et détection d'intrusion." },
      { label: "Durcissement Système & CTF", prompt: "Propose-moi un parcours d'entraînement CTF / pentesting autorisé (reconnaissance éthique, analyse de vulnérabilités web/binaire, durcissement Linux/macOS)." }
    ]
  },
  {
    id: "senior_dev",
    icon: "💻",
    name: "Programmation Niveau Senior / Staff",
    badge: "Architecture & Prod",
    description: "Clean Architecture, DDD, SOLID, TypeScript/React/Next/Node, Python, Rust, Go, Swift, Kotlin, C/C++, PostgreSQL/RLS, systèmes distribués, perf, tests & CI/CD.",
    presets: [
      { label: "Architecture Full-Stack", prompt: "Conçois une architecture full-stack production-ready (React/Next.js + API + PostgreSQL/Supabase + auth + observabilité + CI/CD) en détaillant chaque choix technique." },
      { label: "Revue de Code Senior", prompt: "Passe en mode Staff Engineer Reviewer : je vais te montrer un projet ou un extrait de code, audite sécurité, performance, maintenabilité, complexité et edge cases." },
      { label: "Systèmes Distribués & Perf", prompt: "Explique avec des schémas et du code idiomatique les patterns critiques en production : idempotence, caches, queues, rate limiting, concurrence et profiling." }
    ]
  },
  {
    id: "live_news",
    icon: "📰",
    name: "Actualité en Direct & Veille Multi-Sources",
    badge: "Web Search Auto",
    description: "Activation automatique de la recherche web pour les questions d'actualité, géopolitique, tech/IA, économie, sciences, sorties récentes et dates actuelles avec sources citées.",
    presets: [
      { label: "Briefing Actu du Jour", prompt: "Fais-moi le briefing complet de l'actualité mondiale et française aujourd'hui (géopolitique, économie, tech/IA, sciences) en citant tes sources." },
      { label: "Veille Tech & IA", prompt: "Quelles sont les dernières nouveautés majeures en IA, cybersécurité et développement logiciel cette semaine ?" }
    ]
  },
  {
    id: "french_curriculum",
    icon: "🇫🇷",
    name: "Programmes Scolaires Français (Toutes Spécialités)",
    badge: "Collège · Lycée · Bac",
    description: "Programmes officiels Éducation Nationale : Collège/Brevet, Tronc commun Lycée (Français, Philo 17 notions, HG/EMC, Ens. Scientifique), toutes les spécialités Bac Général (Maths/Expertes, NSI, Physique-Chimie, SVT, SES, HGGSP, HLP, LLCER, SI, Arts…) & Techno (STI2D, STMG, STL, ST2S…), Grand Oral & Parcoursup.",
    presets: [
      { label: "Spé Maths / Expertes", prompt: "Fais-moi une fiche de révision complète niveau Terminale Spé Maths (+ Maths Expertes si pertinent) avec théorèmes, méthodes types Bac et 2 exercices corrigés." },
      { label: "Spé NSI / Physique / SVT", prompt: "Prépare-moi un entraînement type Bac en Spécialité NSI, Physique-Chimie ou SVT (demande-moi d'abord quelle spécialité et quel chapitre je veux réviser)." },
      { label: "Philo · HGGSP · SES · Français", prompt: "Aide-moi à préparer le Bac en Philosophie (17 notions), Français (EAF), SES ou HGGSP avec méthodologie dissertation/commentaire et sujet guidé." },
      { label: "Préparation Grand Oral", prompt: "Aide-moi à préparer mon Grand Oral du Bac selon mes deux spécialités : choix de problématique, plan 10 minutes, arguments solides et simulation des questions du jury." }
    ]
  }
];

function maskSecret(v) {
  const s = String(v || "").trim();
  if (!s) return "";
  if (s.length <= 6) return "••••";
  return `••••${s.slice(-4)}`;
}

function isSafeExternalUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    if (!h || h === "localhost" || h === "::1" || h.endsWith(".local") || h.endsWith(".internal")) return false;
    if (/^(127\.|10\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

function supabaseApiHeaders(apiKey, extra = {}) {
  const key = String(apiKey || "").trim();
  return {
    ...(key ? { apikey: key } : {}),
    ...(key && key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}),
    ...extra
  };
}

function emptyConnectors() {
  const envSbUrl = String(process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const envSbRef = String(process.env.SUPABASE_PROJECT_REF || (envSbUrl.match(/^https:\/\/([a-z0-9-]+)\.supabase\.co/i)?.[1] || "")).trim();
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    react: { enabled: true },
    github: { enabled: true, token: String(process.env.ORBE_GITHUB_TOKEN || process.env.GITHUB_TOKEN || "").trim(), owner: "", username: "" },
    vercel: { enabled: true, token: String(process.env.VERCEL_TOKEN || "").trim(), teamId: String(process.env.VERCEL_TEAM_ID || "").trim(), username: "" },
    supabase: {
      enabled: true,
      accessToken: String(process.env.SUPABASE_ACCESS_TOKEN || "").trim(),
      projectUrl: envSbUrl,
      projectRef: envSbRef,
      apiKey: String(process.env.SUPABASE_API_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || "").trim()
    },
    custom: []
  };
}

async function loadConnectorsConfig() {
  const base = emptyConnectors();
  try {
    const raw = await readBlobText(CONNECTORS_KEY);
    if (!raw) return base;
    const p = JSON.parse(raw);
    const mergeConn = (def, saved) => {
      if (!saved) return def;
      if (saved.disconnected) return { ...saved };
      const out = { ...def, ...saved };
      for (const k of Object.keys(def)) {
        if ((out[k] === "" || out[k] === undefined || out[k] === null) && def[k]) out[k] = def[k];
      }
      return out;
    };
    return {
      ...base,
      ...p,
      react: { ...base.react, ...(p.react || {}) },
      github: mergeConn(base.github, p.github),
      vercel: mergeConn(base.vercel, p.vercel),
      supabase: mergeConn(base.supabase, p.supabase),
      custom: Array.isArray(p.custom) ? p.custom : []
    };
  } catch {
    return base;
  }
}

async function saveConnectorsConfig(cfg) {
  cfg.updatedAt = new Date().toISOString();
  await writeBlobText(CONNECTORS_KEY, JSON.stringify(cfg, null, 2));
}

function publicConnectors(cfg) {
  const ghConnected = Boolean(cfg.github?.token);
  const vcConnected = Boolean(cfg.vercel?.token);
  const sbConnected = Boolean(cfg.supabase?.accessToken || (cfg.supabase?.projectUrl && cfg.supabase?.apiKey));
  return {
    updatedAt: cfg.updatedAt,
    builtins: [
      {
        id: "react",
        name: "React / Rea Studio",
        icon: "⚛️",
        category: "Création de projets",
        connected: true,
        builtinReady: true,
        enabled: cfg.react?.enabled !== false,
        description: "Génère des projets complets React + Vite, Next.js, React + Supabase ou Landing Tailwind avec aperçu interactif immédiat.",
        actions: ["scaffold_project"]
      },
      {
        id: "github",
        name: "GitHub",
        icon: "🐙",
        category: "Dépôts & Code",
        connected: ghConnected,
        enabled: ghConnected && cfg.github?.enabled !== false,
        owner: cfg.github?.owner || cfg.github?.username || "",
        username: cfg.github?.username || "",
        maskedToken: maskSecret(cfg.github?.token),
        description: "Crée des dépôts, lit des fichiers, pousse un projet complet en commit atomique et gère les issues GitHub.",
        actions: ["list_repos", "create_repo", "read_file", "commit_file", "commit_files", "list_issues", "create_issue"]
      },
      {
        id: "vercel",
        name: "Vercel",
        icon: "▲",
        category: "Hébergement & Déploiement",
        connected: vcConnected,
        enabled: vcConnected && cfg.vercel?.enabled !== false,
        username: cfg.vercel?.username || "",
        teamId: cfg.vercel?.teamId || "",
        maskedToken: maskSecret(cfg.vercel?.token),
        description: "Crée des projets Vercel, configure les variables d'environnement et déploie tes sites/apps en direct sur une URL publique.",
        actions: ["list_projects", "create_project", "deploy_files", "list_deployments", "set_env_var"]
      },
      {
        id: "supabase",
        name: "Supabase",
        icon: "⚡",
        category: "Base de données & Auth",
        connected: sbConnected,
        enabled: sbConnected && cfg.supabase?.enabled !== false,
        projectUrl: cfg.supabase?.projectUrl || "",
        projectRef: cfg.supabase?.projectRef || "",
        hasAccessToken: Boolean(cfg.supabase?.accessToken),
        hasApiKey: Boolean(cfg.supabase?.apiKey),
        maskedAccessToken: maskSecret(cfg.supabase?.accessToken),
        maskedApiKey: maskSecret(cfg.supabase?.apiKey),
        description: "Crée des bases Postgres, exécute des migrations SQL + RLS, liste les tables et interroge tes données via PostgREST.",
        actions: ["list_orgs", "list_projects", "create_project", "list_tables", "run_sql", "rest_query"]
      }
    ],
    custom: (cfg.custom || []).map((c) => ({
      id: c.id,
      name: c.name,
      icon: c.icon || "🔌",
      description: c.description || "",
      baseUrl: c.baseUrl,
      authHeader: c.authHeader || "Authorization",
      authPrefix: c.authPrefix ?? "Bearer ",
      hasToken: Boolean(c.token),
      maskedToken: maskSecret(c.token),
      enabled: c.enabled !== false,
      updatedAt: c.updatedAt || null
    }))
  };
}

function emptyKnowledgePrefs() {
  return {
    updatedAt: new Date().toISOString(),
    packs: {
      cybersecurity: true,
      senior_dev: true,
      live_news: true,
      french_curriculum: true
    },
    customNotes: ""
  };
}

async function loadKnowledgePrefs() {
  try {
    const raw = await readBlobText(KNOWLEDGE_KEY);
    if (!raw) return emptyKnowledgePrefs();
    const p = JSON.parse(raw);
    const base = emptyKnowledgePrefs();
    return {
      ...base,
      ...p,
      packs: { ...base.packs, ...(p.packs || {}) },
      customNotes: typeof p.customNotes === "string" ? p.customNotes : ""
    };
  } catch {
    return emptyKnowledgePrefs();
  }
}

async function saveKnowledgePrefs(prefs) {
  prefs.updatedAt = new Date().toISOString();
  await writeBlobText(KNOWLEDGE_KEY, JSON.stringify(prefs, null, 2));
}

function escapeHtmlBasic(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function buildReactScaffold(params = {}) {
  const rawName = String(params.name || "mon-projet-orbe").trim();
  const slug = sanitizeSlug(rawName, "orbe-app");
  const template = ["react-vite", "nextjs", "react-supabase", "landing-tailwind"].includes(params.template)
    ? params.template
    : "react-vite";
  const description = String(params.description || "Application moderne générée par Orbe AI").trim();
  const accent = /^#[0-9a-fA-F]{3,8}$/.test(String(params.accentColor || "")) ? params.accentColor : "#7c6ae6";
  const features = Array.isArray(params.features) && params.features.length
    ? params.features.slice(0, 8).map((f) => String(f).trim()).filter(Boolean)
    : ["Interface réactive moderne", "Architecture composants propre", "Prêt pour GitHub & Vercel", "Design responsive mobile & desktop"];

  let files = [];
  if (template === "nextjs") {
    files = [
      {
        path: "package.json",
        content: JSON.stringify({
          name: slug,
          version: "0.1.0",
          private: true,
          scripts: { dev: "next dev", build: "next build", start: "next start" },
          dependencies: { next: "^15.1.0", react: "^19.0.0", "react-dom": "^19.0.0" }
        }, null, 2) + "\n"
      },
      { path: "next.config.mjs", content: "/** @type {import('next').NextConfig} */\nconst nextConfig = {};\nexport default nextConfig;\n" },
      {
        path: "app/layout.jsx",
        content: `import "./globals.css";\nexport const metadata = { title: ${JSON.stringify(rawName)}, description: ${JSON.stringify(description)} };\nexport default function RootLayout({ children }) {\n  return <html lang="fr"><body>{children}</body></html>;\n}\n`
      },
      {
        path: "app/globals.css",
        content: `:root { --accent: ${accent}; }\n* { box-sizing: border-box; }\nbody { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0f1016; color: #f4f4f8; }\n.wrap { max-width: 960px; margin: 0 auto; padding: 48px 20px; }\n.hero { padding: 36px; border-radius: 20px; background: linear-gradient(135deg, rgba(124,106,230,.18), rgba(255,255,255,.04)); border: 1px solid rgba(255,255,255,.1); }\n.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; margin-top: 24px; }\n.card { padding: 20px; border-radius: 16px; background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.08); }\n.btn { display: inline-block; margin-top: 16px; padding: 10px 18px; border-radius: 10px; background: var(--accent); color: #fff; text-decoration: none; font-weight: 600; border: 0; cursor: pointer; }\n`
      },
      {
        path: "app/page.jsx",
        content: `"use client";\nimport { useState } from "react";\n\nconst FEATURES = ${JSON.stringify(features, null, 2)};\n\nexport default function HomePage() {\n  const [count, setCount] = useState(0);\n  return (\n    <main className="wrap">\n      <section className="hero">\n        <h1>${rawName.replace(/[`${}]/g, "")}</h1>\n        <p>${description.replace(/[`${}]/g, "")}</p>\n        <button className="btn" onClick={() => setCount((c) => c + 1)}>Actions testées : {count}</button>\n      </section>\n      <section className="grid">\n        {FEATURES.map((f, i) => (\n          <article className="card" key={i}><h3>0{i + 1} · {f}</h3><p>Module prêt à être enrichi avec vos données métier.</p></article>\n        ))}\n      </section>\n    </main>\n  );\n}\n`
      },
      { path: "README.md", content: `# ${rawName}\n\n${description}\n\n## Démarrage\n\n\`\`\`bash\nnpm install\nnpm run dev\n\`\`\`\n` }
    ];
  } else {
    const deps = { react: "^19.0.0", "react-dom": "^19.0.0" };
    if (template === "react-supabase") deps["@supabase/supabase-js"] = "^2.49.0";
    files = [
      {
        path: "package.json",
        content: JSON.stringify({
          name: slug,
          version: "0.1.0",
          private: true,
          type: "module",
          scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
          dependencies: deps,
          devDependencies: { "@vitejs/plugin-react": "^4.3.4", vite: "^6.0.0" }
        }, null, 2) + "\n"
      },
      { path: "vite.config.js", content: `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\nexport default defineConfig({ plugins: [react()] });\n` },
      { path: "vercel.json", content: JSON.stringify({ rewrites: [{ source: "/(.*)", destination: "/index.html" }] }, null, 2) + "\n" },
      {
        path: "index.html",
        content: `<!doctype html>\n<html lang="fr">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <title>${escapeHtmlBasic(rawName)}</title>\n</head>\n<body>\n  <div id="root"></div>\n  <script type="module" src="/src/main.jsx"></script>\n</body>\n</html>\n`
      },
      {
        path: "src/main.jsx",
        content: `import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\nimport "./index.css";\n\ncreateRoot(document.getElementById("root")).render(<React.StrictMode><App /></React.StrictMode>);\n`
      },
      {
        path: "src/index.css",
        content: `:root { --accent: ${accent}; }\n* { box-sizing: border-box; }\nbody { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0d0e14; color: #f5f5fa; }\n.wrap { max-width: 980px; margin: 0 auto; padding: 48px 20px; }\n.hero { padding: 36px; border-radius: 22px; background: radial-gradient(circle at top right, rgba(124,106,230,.28), rgba(255,255,255,.03)); border: 1px solid rgba(255,255,255,.1); }\n.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; margin-top: 24px; }\n.card { padding: 20px; border-radius: 16px; background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.08); }\n.btn { margin-top: 16px; padding: 10px 18px; border-radius: 10px; background: var(--accent); color: #fff; font-weight: 600; border: 0; cursor: pointer; }\n`
      },
      {
        path: "src/App.jsx",
        content: `import { useState } from "react";\n${template === "react-supabase" ? 'import { supabase } from "./lib/supabase.js";\n' : ""}\nconst FEATURES = ${JSON.stringify(features, null, 2)};\n\nexport default function App() {\n  const [items, setItems] = useState(FEATURES);\n  const [draft, setDraft] = useState("");\n\n  const addItem = (e) => {\n    e.preventDefault();\n    if (!draft.trim()) return;\n    setItems((prev) => [draft.trim(), ...prev]);\n    setDraft("");\n  };\n\n  return (\n    <main className="wrap">\n      <section className="hero">\n        <h1>${rawName.replace(/[`${}]/g, "")}</h1>\n        <p>${description.replace(/[`${}]/g, "")}</p>\n        ${template === "react-supabase" ? "<p style={{opacity:.75,fontSize:13}}>Supabase client : {supabase ? 'configuré ✓' : 'ajoutez VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY'}</p>" : ""}\n        <form onSubmit={addItem} style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}>\n          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Ajouter un élément…" style={{ padding: "10px 14px", borderRadius: 10, border: "1px solid rgba(255,255,255,.15)", background: "rgba(0,0,0,.25)", color: "#fff", minWidth: 220 }} />\n          <button className="btn" style={{ marginTop: 0 }} type="submit">＋ Ajouter</button>\n        </form>\n      </section>\n      <section className="grid">\n        {items.map((f, i) => (\n          <article className="card" key={i}><h3>0{i + 1} · {f}</h3><p>Composant React prêt pour la production.</p></article>\n        ))}\n      </section>\n    </main>\n  );\n}\n`
      },
      { path: "README.md", content: `# ${rawName}\n\n${description}\n\n## Stack\n- Template : \`${template}\`\n- Généré avec Orbe AI\n\n## Démarrage local\n\`\`\`bash\nnpm install\nnpm run dev\n\`\`\`\n` }
    ];
    if (template === "react-supabase") {
      files.push({
        path: "src/lib/supabase.js",
        content: `import { createClient } from "@supabase/supabase-js";\n\nconst url = import.meta.env.VITE_SUPABASE_URL || "";\nconst key = import.meta.env.VITE_SUPABASE_ANON_KEY || "";\n\nexport const supabase = (url && key) ? createClient(url, key) : null;\n`
      });
      files.push({
        path: ".env.example",
        content: "VITE_SUPABASE_URL=https://votre-projet.supabase.co\nVITE_SUPABASE_ANON_KEY=votre-cle-anon\n"
      });
    }
  }

  // Allow custom files passed directly by the model to override or extend the scaffold
  if (Array.isArray(params.files) && params.files.length) {
    const byPath = new Map(files.map((f) => [f.path, f.content]));
    for (const item of params.files.slice(0, 40)) {
      const p = String(item?.path || item?.file || "").replace(/^\/+/, "").trim();
      if (!p || p.includes("..")) continue;
      const content = String(item?.content ?? item?.data ?? "").slice(0, 150_000);
      byPath.set(p, content);
    }
    files = [...byPath.entries()].map(([path, content]) => ({ path, content }));
  }

  const previewHtml = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtmlBasic(rawName)}</title>
  <style>
    :root{--accent:${accent};}
    *{box-sizing:border-box}
    body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#0d0e14;color:#f4f4fa;padding:28px 18px}
    .wrap{max-width:860px;margin:0 auto}
    .hero{padding:28px;border-radius:20px;background:radial-gradient(circle at top right,rgba(124,106,230,.3),rgba(255,255,255,.03));border:1px solid rgba(255,255,255,.12)}
    .tag{display:inline-block;font-size:11.5px;padding:4px 10px;border-radius:999px;background:rgba(124,106,230,.22);border:1px solid rgba(124,106,230,.45);margin-bottom:10px}
    h1{margin:0 0 8px;font-size:26px}
    p{margin:0;color:rgba(244,244,250,.76);line-height:1.55}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;margin-top:20px}
    .card{padding:16px;border-radius:14px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08)}
    .card h3{margin:0 0 6px;font-size:15px}
    .row{display:flex;gap:8px;margin-top:16px;flex-wrap:wrap}
    input{flex:1;min-width:180px;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:rgba(0,0,0,.3);color:#fff}
    button{padding:10px 16px;border-radius:10px;border:0;background:var(--accent);color:#fff;font-weight:600;cursor:pointer}
    .files{margin-top:22px;padding:14px 16px;border-radius:14px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);font-size:12.5px}
    .files code{display:inline-block;margin:3px 6px 3px 0;padding:3px 8px;border-radius:7px;background:rgba(255,255,255,.07)}
  </style>
</head>
<body>
  <div class="wrap">
    <section class="hero">
      <span class="tag">⚛️ ${escapeHtmlBasic(template)} · Généré par Orbe AI</span>
      <h1>${escapeHtmlBasic(rawName)}</h1>
      <p>${escapeHtmlBasic(description)}</p>
      <form class="row" onsubmit="event.preventDefault();addFeat()">
        <input id="inp" placeholder="Tester l'interactivité : ajouter une fonctionnalité…">
        <button type="submit">＋ Ajouter</button>
      </form>
    </section>
    <section class="grid" id="grid"></section>
    <section class="files">
      <strong>Fichiers prêts (${files.length}) :</strong><br>
      ${files.map((f) => `<code>${escapeHtmlBasic(f.path)}</code>`).join("")}
    </section>
  </div>
  <script>
    const list = ${JSON.stringify(features)};
    function render(){
      document.getElementById('grid').innerHTML = list.map((f,i)=>'<article class="card"><h3>0'+(i+1)+' · '+f.replace(/</g,'&lt;')+'</h3><p>Module interactif prêt à être poussé sur GitHub ou déployé sur Vercel.</p></article>').join('');
    }
    function addFeat(){
      const el=document.getElementById('inp');
      if(!el.value.trim())return;
      list.unshift(el.value.trim()); el.value=''; render();
    }
    render();
  </script>
</body>
</html>`;

  return { name: rawName, slug, template, description, files, previewHtml };
}

async function runGithubAction(cfg, params = {}) {
  const token = cfg.github?.token;
  if (!token) throw new Error("Connecteur GitHub non configuré. Ajoutez votre token dans 🧩 Plugins → Connecteurs Pro.");
  const act = String(params.action || "list_repos").trim();
  const ghHeaders = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "orbe-gateway",
    "Content-Type": "application/json"
  };

  if (act === "list_repos") {
    const r = await fetch("https://api.github.com/user/repos?sort=updated&per_page=20", { headers: ghHeaders });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || `GitHub HTTP ${r.status}`);
    return {
      repos: d.map((x) => ({
        full_name: x.full_name,
        name: x.name,
        private: x.private,
        url: x.html_url,
        default_branch: x.default_branch,
        updated_at: x.updated_at
      }))
    };
  }

  if (act === "create_repo") {
    const name = sanitizeSlug(params.name || params.repo, "orbe-project");
    const r = await fetch("https://api.github.com/user/repos", {
      method: "POST",
      headers: ghHeaders,
      body: JSON.stringify({
        name,
        description: String(params.description || "Projet créé avec Orbe AI").slice(0, 200),
        private: Boolean(params.private),
        auto_init: true
      })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || `GitHub create_repo HTTP ${r.status}`);
    return { full_name: d.full_name, name: d.name, url: d.html_url, default_branch: d.default_branch || "main" };
  }

  const owner = String(params.owner || cfg.github?.owner || cfg.github?.username || "").trim();
  const repo = String(params.repo || "").trim();
  if (!owner || !repo) throw new Error("Les paramètres 'owner' et 'repo' sont requis pour cette action GitHub.");

  if (act === "read_file") {
    const filePath = String(params.path || "README.md").replace(/^\/+/, "");
    const refQ = params.branch ? `?ref=${encodeURIComponent(params.branch)}` : "";
    const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${filePath}${refQ}`, { headers: ghHeaders });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || `GitHub read_file HTTP ${r.status}`);
    const decoded = d.content ? Buffer.from(d.content, "base64").toString("utf8").slice(0, 20_000) : "";
    return { path: d.path, sha: d.sha, size: d.size, content: decoded };
  }

  if (act === "commit_file") {
    const filePath = String(params.path || "").replace(/^\/+/, "");
    if (!filePath) throw new Error("'path' requis pour commit_file");
    const branch = String(params.branch || "main");
    let sha = params.sha;
    if (!sha) {
      const check = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${filePath}?ref=${encodeURIComponent(branch)}`, { headers: ghHeaders });
      if (check.ok) {
        const meta = await check.json();
        sha = meta.sha;
      }
    }
    const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${filePath}`, {
      method: "PUT",
      headers: ghHeaders,
      body: JSON.stringify({
        message: String(params.message || `feat: update ${filePath} via Orbe AI`).slice(0, 140),
        branch,
        ...(sha ? { sha } : {}),
        content: Buffer.from(String(params.content ?? ""), "utf8").toString("base64")
      })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || `GitHub commit_file HTTP ${r.status}`);
    return { path: filePath, commitSha: d.commit?.sha, url: d.content?.html_url || `https://github.com/${owner}/${repo}` };
  }

  if (act === "commit_files") {
    let files = Array.isArray(params.files) ? params.files : [];
    if ((!files.length || params.useLastScaffold) && useBlob()) {
      const rawScaf = await readBlobText(LAST_SCAFFOLD_KEY);
      if (rawScaf) {
        const parsed = JSON.parse(rawScaf);
        if (Array.isArray(parsed.files)) files = parsed.files;
      }
    }
    if (!files.length) throw new Error("Aucun fichier à committer. Utilisez react.scaffold_project ou fournissez 'files'.");
    const branch = String(params.branch || "main");
    let refRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`, { headers: ghHeaders });
    if (!refRes.ok) {
      // Initialize empty repo with README first
      await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/README.md`, {
        method: "PUT",
        headers: ghHeaders,
        body: JSON.stringify({ message: "chore: init repo via Orbe AI", content: Buffer.from(`# ${repo}\n`, "utf8").toString("base64") })
      });
      refRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`, { headers: ghHeaders });
    }
    const refData = await refRes.json();
    if (!refRes.ok) throw new Error(refData.message || `Branche introuvable : ${branch}`);
    const headSha = refData.object.sha;
    const commitRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${headSha}`, { headers: ghHeaders });
    const commitData = await commitRes.json();
    const baseTreeSha = commitData.tree.sha;

    const treeItems = [];
    for (const f of files.slice(0, 40)) {
      const p = String(f.path || f.file || "").replace(/^\/+/, "");
      if (!p || p.includes("..")) continue;
      const bRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`, {
        method: "POST",
        headers: ghHeaders,
        body: JSON.stringify({ content: String(f.content ?? f.data ?? ""), encoding: "utf-8" })
      });
      const bData = await bRes.json();
      if (!bRes.ok) throw new Error(bData.message || `Blob failed for ${p}`);
      treeItems.push({ path: p, mode: "100644", type: "blob", sha: bData.sha });
    }

    const tRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`, {
      method: "POST",
      headers: ghHeaders,
      body: JSON.stringify({ base_tree: baseTreeSha, tree: treeItems })
    });
    const tData = await tRes.json();
    if (!tRes.ok) throw new Error(tData.message || "Création arbre Git échouée");

    const cRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`, {
      method: "POST",
      headers: ghHeaders,
      body: JSON.stringify({
        message: String(params.message || `feat: push ${treeItems.length} files via Orbe AI`).slice(0, 140),
        tree: tData.sha,
        parents: [headSha]
      })
    });
    const cData = await cRes.json();
    if (!cRes.ok) throw new Error(cData.message || "Création commit Git échouée");

    const uRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(branch)}`, {
      method: "PATCH",
      headers: ghHeaders,
      body: JSON.stringify({ sha: cData.sha })
    });
    if (!uRes.ok) throw new Error(`Mise à jour ref HTTP ${uRes.status}`);
    return { repo: `${owner}/${repo}`, branch, commitSha: cData.sha, filesCommitted: treeItems.length, url: `https://github.com/${owner}/${repo}` };
  }

  if (act === "list_issues") {
    const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&per_page=20`, { headers: ghHeaders });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || `GitHub list_issues HTTP ${r.status}`);
    return { issues: d.map((i) => ({ number: i.number, title: i.title, state: i.state, url: i.html_url })) };
  }

  if (act === "create_issue") {
    const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`, {
      method: "POST",
      headers: ghHeaders,
      body: JSON.stringify({ title: String(params.title || "Nouvelle tâche Orbe"), body: String(params.body || "") })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || `GitHub create_issue HTTP ${r.status}`);
    return { number: d.number, title: d.title, url: d.html_url };
  }

  throw new Error(`Action GitHub inconnue : ${act}`);
}

async function runVercelAction(cfg, params = {}) {
  const token = cfg.vercel?.token;
  if (!token) throw new Error("Connecteur Vercel non configuré. Ajoutez votre token dans 🧩 Plugins → Connecteurs Pro.");
  const act = String(params.action || "list_projects").trim();
  const teamId = String(params.teamId || cfg.vercel?.teamId || "").trim();
  const tq = (sep = "?") => (teamId ? `${sep}teamId=${encodeURIComponent(teamId)}` : "");
  const vcHeaders = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json"
  };

  if (act === "list_projects") {
    const r = await fetch(`https://api.vercel.com/v9/projects?limit=20${tq("&")}`, { headers: vcHeaders });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error?.message || `Vercel HTTP ${r.status}`);
    return { projects: (d.projects || []).map((p) => ({ id: p.id, name: p.name, framework: p.framework, updatedAt: p.updatedAt })) };
  }

  if (act === "create_project") {
    const name = sanitizeSlug(params.name, "orbe-project");
    const payload = { name };
    if (params.framework) payload.framework = String(params.framework);
    if (params.gitRepo) payload.gitRepository = { type: "github", repo: String(params.gitRepo) };
    const r = await fetch(`https://api.vercel.com/v10/projects${tq("?")}`, { method: "POST", headers: vcHeaders, body: JSON.stringify(payload) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error?.message || `Vercel create_project HTTP ${r.status}`);
    return { id: d.id, name: d.name, framework: d.framework };
  }

  if (act === "deploy_files") {
    let files = Array.isArray(params.files) ? params.files : [];
    let inferredName = params.name;
    let inferredFramework = params.framework;
    if ((!files.length || params.useLastScaffold) && useBlob()) {
      const rawScaf = await readBlobText(LAST_SCAFFOLD_KEY);
      if (rawScaf) {
        const parsed = JSON.parse(rawScaf);
        if (Array.isArray(parsed.files)) files = parsed.files;
        if (!inferredName) inferredName = parsed.slug;
        if (!inferredFramework) inferredFramework = parsed.template === "nextjs" ? "nextjs" : "vite";
      }
    }
    if (!files.length) throw new Error("Aucun fichier à déployer. Générez d'abord un projet avec react.scaffold_project ou fournissez 'files'.");
    const name = sanitizeSlug(inferredName, "orbe-app");
    const vFiles = files.slice(0, 40).map((f) => ({
      file: String(f.file || f.path || "").replace(/^\/+/, ""),
      data: String(f.data ?? f.content ?? ""),
      encoding: "utf-8"
    })).filter((f) => f.file && !f.file.includes(".."));
    const body = {
      name,
      files: vFiles,
      target: params.target === "preview" ? undefined : "production",
      ...(inferredFramework ? { projectSettings: { framework: inferredFramework } } : {})
    };
    const r = await fetch(`https://api.vercel.com/v13/deployments${tq("?")}`, { method: "POST", headers: vcHeaders, body: JSON.stringify(body) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error?.message || `Vercel deploy_files HTTP ${r.status}`);
    return { id: d.id, name: d.name, url: d.url ? `https://${d.url}` : null, readyState: d.readyState, inspectorUrl: d.inspectorUrl };
  }

  if (act === "list_deployments") {
    const pq = params.projectId ? `&projectId=${encodeURIComponent(params.projectId)}` : "";
    const r = await fetch(`https://api.vercel.com/v6/deployments?limit=10${pq}${tq("&")}`, { headers: vcHeaders });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error?.message || `Vercel list_deployments HTTP ${r.status}`);
    return { deployments: (d.deployments || []).map((x) => ({ uid: x.uid, name: x.name, url: `https://${x.url}`, state: x.state, target: x.target })) };
  }

  if (act === "set_env_var") {
    const projectId = String(params.projectId || params.project || "").trim();
    const key = String(params.key || "").trim();
    if (!projectId || !key) throw new Error("projectId et key sont requis");
    const r = await fetch(`https://api.vercel.com/v10/projects/${encodeURIComponent(projectId)}/env?upsert=true${tq("&")}`, {
      method: "POST",
      headers: vcHeaders,
      body: JSON.stringify({
        key,
        value: String(params.value ?? ""),
        type: "encrypted",
        target: Array.isArray(params.target) ? params.target : ["production", "preview", "development"]
      })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error?.message || `Vercel set_env_var HTTP ${r.status}`);
    return { ok: true, key, id: d.created?.id || d.id || null };
  }

  throw new Error(`Action Vercel inconnue : ${act}`);
}

async function runSupabaseAction(cfg, params = {}) {
  const accessToken = cfg.supabase?.accessToken || "";
  const projectUrl = String(params.projectUrl || cfg.supabase?.projectUrl || "").replace(/\/+$/, "");
  const apiKey = cfg.supabase?.apiKey || "";
  const projectRef = String(params.projectRef || cfg.supabase?.projectRef || (projectUrl.match(/^https:\/\/([a-z0-9-]+)\.supabase\.co/i)?.[1] || "")).trim();
  const act = String(params.action || "list_projects").trim();

  const mgmtHeaders = { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" };

  if (act === "list_orgs") {
    if (!accessToken) throw new Error("Token d'accès Supabase (sbp_…) requis pour list_orgs.");
    const r = await fetch("https://api.supabase.com/v1/organizations", { headers: mgmtHeaders });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || `Supabase HTTP ${r.status}`);
    return { organizations: d };
  }

  if (act === "list_projects") {
    if (!accessToken) throw new Error("Token d'accès Supabase (sbp_…) requis pour list_projects.");
    const r = await fetch("https://api.supabase.com/v1/projects", { headers: mgmtHeaders });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || `Supabase HTTP ${r.status}`);
    return { projects: (Array.isArray(d) ? d : []).map((p) => ({ id: p.id, name: p.name, region: p.region, status: p.status, url: `https://${p.id}.supabase.co` })) };
  }

  if (act === "create_project") {
    if (!accessToken) throw new Error("Token d'accès Supabase (sbp_…) requis pour create_project.");
    const r = await fetch("https://api.supabase.com/v1/projects", {
      method: "POST",
      headers: mgmtHeaders,
      body: JSON.stringify({
        name: String(params.name || "orbe-db").slice(0, 60),
        organization_id: String(params.organization_id || ""),
        db_pass: String(params.db_pass || crypto.randomBytes(16).toString("base64url")),
        region: String(params.region || "eu-west-3")
      })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.message || `Supabase create_project HTTP ${r.status}`);
    return { id: d.id, name: d.name, region: d.region, status: d.status, url: d.id ? `https://${d.id}.supabase.co` : null };
  }

  if (act === "run_sql") {
    if (!accessToken || !projectRef) throw new Error("Token d'accès Supabase (sbp_…) et projectRef requis pour exécuter du SQL.");
    const query = String(params.query || params.sql || "").trim();
    if (!query) throw new Error("Requête SQL vide.");
    const r = await fetch(`https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/database/query`, {
      method: "POST",
      headers: mgmtHeaders,
      body: JSON.stringify({ query })
    });
    const text = await r.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = text.slice(0, 8000); }
    if (!r.ok) throw new Error(typeof parsed === "object" ? (parsed.message || parsed.error || `SQL HTTP ${r.status}`) : text.slice(0, 300));
    return { projectRef, result: parsed };
  }

  if (act === "list_tables") {
    if (accessToken && projectRef) {
      return runSupabaseAction(cfg, { action: "run_sql", projectRef, query: "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name;" });
    }
    if (projectUrl && apiKey) {
      const r = await fetch(`${projectUrl}/rest/v1/`, { headers: supabaseApiHeaders(apiKey) });
      if (r.ok) {
        const d = await r.json();
        const tables = Object.keys(d.paths || {}).filter((p) => p !== "/" && !p.startsWith("/rpc/")).map((p) => p.slice(1));
        return { projectUrl, tables };
      }
      throw new Error("La liste automatique des tables nécessite un Access Token Supabase (sbp_…) ; utilisez rest_query en précisant le nom de la table.");
    }
    throw new Error("Configurez Supabase (Access Token + projectRef ou URL + clé API) dans 🧩 Plugins.");
  }

  if (act === "rest_query") {
    if (!projectUrl || !apiKey) throw new Error("URL du projet Supabase et clé API requis pour rest_query.");
    if (!isSafeExternalUrl(projectUrl)) throw new Error("URL Supabase invalide.");
    const table = String(params.table || "").replace(/[^a-zA-Z0-9_-]/g, "");
    if (!table) throw new Error("Nom de table requis.");
    const method = ["GET", "POST", "PATCH", "DELETE"].includes(String(params.method || "GET").toUpperCase())
      ? String(params.method || "GET").toUpperCase()
      : "GET";
    const qs = params.query ? `?${String(params.query).replace(/^\?/, "")}` : "";
    const r = await fetch(`${projectUrl}/rest/v1/${table}${qs}`, {
      method,
      headers: supabaseApiHeaders(apiKey, {
        "Content-Type": "application/json",
        Prefer: "return=representation"
      }),
      ...(method !== "GET" && params.body !== undefined ? { body: JSON.stringify(params.body) } : {})
    });
    const text = await r.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = text.slice(0, 8000); }
    if (!r.ok) throw new Error(typeof parsed === "object" ? (parsed.message || `PostgREST HTTP ${r.status}`) : text.slice(0, 300));
    return { status: r.status, table, data: parsed };
  }

  throw new Error(`Action Supabase inconnue : ${act}`);
}

async function runCustomConnectorAction(cfg, params = {}) {
  const id = String(params.id || params.pluginId || "").trim();
  const plugin = (cfg.custom || []).find((c) => c.id === id);
  if (!plugin) throw new Error(`Connecteur personnalisé introuvable : ${id}`);
  if (plugin.enabled === false) throw new Error(`Connecteur « ${plugin.name} » désactivé.`);
  const base = String(plugin.baseUrl || "").replace(/\/+$/, "");
  const path = String(params.path || "").trim();
  const fullUrl = path ? `${base}/${path.replace(/^\/+/, "")}` : base;
  if (!isSafeExternalUrl(fullUrl)) throw new Error("URL cible refusée (HTTPS public obligatoire).");
  const method = ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(String(params.method || "GET").toUpperCase())
    ? String(params.method || "GET").toUpperCase()
    : "GET";
  const reqHeaders = { "Content-Type": "application/json", "User-Agent": "orbe-gateway" };
  if (plugin.token && plugin.authHeader) {
    reqHeaders[plugin.authHeader] = `${plugin.authPrefix ?? "Bearer "}${plugin.token}`;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const r = await fetch(fullUrl, {
      method,
      headers: reqHeaders,
      signal: ctrl.signal,
      ...(method !== "GET" && params.body !== undefined ? { body: typeof params.body === "string" ? params.body : JSON.stringify(params.body) } : {})
    });
    const text = await r.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text.slice(0, 12_000); }
    return { status: r.status, ok: r.ok, data };
  } finally {
    clearTimeout(timer);
  }
}

async function handleConnectorsGet(headers) {
  const cfg = await loadConnectorsConfig();
  return Response.json({ ok: true, connectors: publicConnectors(cfg) }, { status: 200, headers: { ...headers, "Cache-Control": "no-store" } });
}

async function handleConnectorsPost(headers, body) {
  const action = String(body?.action || "").trim();
  const cfg = await loadConnectorsConfig();

  if (action === "save_connector") {
    const id = String(body.id || "").toLowerCase().trim();
    if (id === "react") {
      cfg.react.enabled = body.enabled !== false;
      await saveConnectorsConfig(cfg);
      return Response.json({ ok: true, message: "React / Rea Studio mis à jour", connectors: publicConnectors(cfg) }, { status: 200, headers });
    }
    if (id === "github") {
      const token = String(body.token || "").trim() || cfg.github.token;
      if (!token) return Response.json({ error: "Token GitHub requis (ghp_… ou github_pat_…)" }, { status: 400, headers });
      const vr = await fetch("https://api.github.com/user", {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "orbe-gateway" }
      });
      const vd = await vr.json().catch(() => ({}));
      if (!vr.ok) return Response.json({ error: `Token GitHub invalide : ${vd.message || `HTTP ${vr.status}`}` }, { status: 400, headers });
      cfg.github = {
        enabled: true,
        disconnected: false,
        token,
        username: vd.login || "",
        owner: String(body.owner || vd.login || "").trim()
      };
      await saveConnectorsConfig(cfg);
      return Response.json({ ok: true, message: `GitHub connecté (@${vd.login})`, connectors: publicConnectors(cfg) }, { status: 200, headers });
    }
    if (id === "vercel") {
      const token = String(body.token || "").trim() || cfg.vercel.token;
      if (!token) return Response.json({ error: "Token API Vercel requis" }, { status: 400, headers });
      const vr = await fetch("https://api.vercel.com/v2/user", { headers: { Authorization: `Bearer ${token}` } });
      const vd = await vr.json().catch(() => ({}));
      if (!vr.ok) return Response.json({ error: `Token Vercel invalide : ${vd.error?.message || `HTTP ${vr.status}`}` }, { status: 400, headers });
      cfg.vercel = {
        enabled: true,
        disconnected: false,
        token,
        username: vd.user?.username || vd.user?.email || "",
        teamId: String(body.teamId ?? cfg.vercel.teamId ?? "").trim()
      };
      await saveConnectorsConfig(cfg);
      return Response.json({ ok: true, message: `Vercel connecté (${cfg.vercel.username || "OK"})`, connectors: publicConnectors(cfg) }, { status: 200, headers });
    }
    if (id === "supabase") {
      const accessToken = String(body.accessToken || "").trim() || cfg.supabase.accessToken;
      const projectUrl = String(body.projectUrl ?? cfg.supabase.projectUrl ?? "").trim().replace(/\/+$/, "");
      const apiKey = String(body.apiKey || "").trim() || cfg.supabase.apiKey;
      const projectRef = String(body.projectRef || (projectUrl.match(/^https:\/\/([a-z0-9-]+)\.supabase\.co/i)?.[1] || cfg.supabase.projectRef || "")).trim();
      if (!accessToken && !(projectUrl && apiKey)) {
        return Response.json({ error: "Fournissez un Access Token Supabase (sbp_…) et/ou une URL + clé API du projet." }, { status: 400, headers });
      }
      let verifyMsg = "Supabase configuré";
      if (accessToken) {
        const vr = await fetch("https://api.supabase.com/v1/projects", { headers: { Authorization: `Bearer ${accessToken}` } });
        if (!vr.ok) return Response.json({ error: `Access Token Supabase invalide (HTTP ${vr.status})` }, { status: 400, headers });
        const list = await vr.json().catch(() => []);
        verifyMsg = `Supabase connecté (${Array.isArray(list) ? list.length : 0} projet(s))`;
      } else if (projectUrl && apiKey) {
        if (!isSafeExternalUrl(projectUrl)) return Response.json({ error: "URL Supabase invalide (https://...)" }, { status: 400, headers });
        const vr = await fetch(`${projectUrl}/auth/v1/settings`, { headers: supabaseApiHeaders(apiKey) });
        if (!vr.ok) return Response.json({ error: `Connexion projet Supabase échouée (HTTP ${vr.status})` }, { status: 400, headers });
        verifyMsg = `Projet Supabase connecté (${projectRef || projectUrl})`;
      }
      cfg.supabase = { enabled: true, disconnected: false, accessToken, projectUrl, projectRef, apiKey };
      await saveConnectorsConfig(cfg);
      return Response.json({ ok: true, message: verifyMsg, connectors: publicConnectors(cfg) }, { status: 200, headers });
    }
    if (id === "custom") {
      const name = String(body.name || "").trim().slice(0, 64);
      const baseUrl = String(body.baseUrl || "").trim();
      if (!name || !isSafeExternalUrl(baseUrl)) {
        return Response.json({ error: "Nom et URL HTTPS publique valides requis." }, { status: 400, headers });
      }
      const slug = sanitizeSlug(body.slug || name, "api");
      const entry = {
        id: slug,
        name,
        icon: String(body.icon || "🔌").slice(0, 4),
        description: String(body.description || "").trim().slice(0, 220),
        baseUrl: baseUrl.replace(/\/+$/, ""),
        authHeader: String(body.authHeader || "Authorization").trim().slice(0, 64),
        authPrefix: body.authPrefix !== undefined ? String(body.authPrefix).slice(0, 32) : "Bearer ",
        token: String(body.token || "").trim(),
        enabled: true,
        updatedAt: new Date().toISOString()
      };
      const idx = cfg.custom.findIndex((c) => c.id === slug);
      if (idx >= 0) {
        if (!entry.token) entry.token = cfg.custom[idx].token;
        cfg.custom[idx] = entry;
      } else {
        cfg.custom.push(entry);
      }
      await saveConnectorsConfig(cfg);
      return Response.json({ ok: true, message: `Connecteur « ${name} » enregistré`, connectors: publicConnectors(cfg) }, { status: 200, headers });
    }
    return Response.json({ error: `Connecteur inconnu : ${id}` }, { status: 400, headers });
  }

  if (action === "toggle_connector") {
    const id = String(body.id || "").trim();
    const enabled = Boolean(body.enabled);
    if (["react", "github", "vercel", "supabase"].includes(id)) {
      cfg[id].enabled = enabled;
    } else {
      const c = cfg.custom.find((x) => x.id === id);
      if (!c) return Response.json({ error: "Connecteur introuvable" }, { status: 404, headers });
      c.enabled = enabled;
    }
    await saveConnectorsConfig(cfg);
    return Response.json({ ok: true, connectors: publicConnectors(cfg) }, { status: 200, headers });
  }

  if (action === "delete_connector") {
    const id = String(body.id || "").trim();
    if (id === "github") cfg.github = { enabled: false, disconnected: true, token: "", owner: "", username: "" };
    else if (id === "vercel") cfg.vercel = { enabled: false, disconnected: true, token: "", teamId: "", username: "" };
    else if (id === "supabase") cfg.supabase = { enabled: false, disconnected: true, accessToken: "", projectUrl: "", projectRef: "", apiKey: "" };
    else cfg.custom = cfg.custom.filter((x) => x.id !== id);
    await saveConnectorsConfig(cfg);
    return Response.json({ ok: true, connectors: publicConnectors(cfg) }, { status: 200, headers });
  }

  if (action === "run_connector") {
    const connector = String(body.connector || "").toLowerCase().trim();
    const params = body.params && typeof body.params === "object" ? body.params : body;
    try {
      if (connector === "react" || connector === "rea") {
        const scaf = buildReactScaffold(params);
        if (useBlob()) {
          await writeBlobText(LAST_SCAFFOLD_KEY, JSON.stringify({
            name: scaf.name,
            slug: scaf.slug,
            template: scaf.template,
            files: scaf.files,
            createdAt: new Date().toISOString()
          })).catch(() => {});
        }
        return Response.json({
          ok: true,
          connector: "react",
          action: "scaffold_project",
          result: {
            name: scaf.name,
            slug: scaf.slug,
            template: scaf.template,
            fileCount: scaf.files.length,
            files: scaf.files.map((f) => ({ path: f.path, bytes: Buffer.byteLength(f.content, "utf8") })),
            previewHtml: scaf.previewHtml
          }
        }, { status: 200, headers });
      }
      if (connector === "github") {
        const result = await runGithubAction(cfg, params);
        return Response.json({ ok: true, connector: "github", action: params.action, result }, { status: 200, headers });
      }
      if (connector === "vercel") {
        const result = await runVercelAction(cfg, params);
        return Response.json({ ok: true, connector: "vercel", action: params.action, result }, { status: 200, headers });
      }
      if (connector === "supabase") {
        const result = await runSupabaseAction(cfg, params);
        return Response.json({ ok: true, connector: "supabase", action: params.action, result }, { status: 200, headers });
      }
      if (connector === "custom" || cfg.custom.some((c) => c.id === connector)) {
        const result = await runCustomConnectorAction(cfg, { ...params, id: params.id || connector });
        return Response.json({ ok: true, connector, action: "call", result }, { status: 200, headers });
      }
      return Response.json({ error: `Connecteur inconnu : ${connector}` }, { status: 400, headers });
    } catch (e) {
      return Response.json({ error: String(e?.message || e) }, { status: 400, headers });
    }
  }

  return Response.json({ error: `Action connecteur inconnue : ${action}` }, { status: 400, headers });
}

async function handleKnowledgeGet(headers) {
  const prefs = await loadKnowledgePrefs();
  return Response.json(
    {
      ok: true,
      packs: KNOWLEDGE_PACK_CATALOG.map((p) => ({ ...p, enabled: prefs.packs[p.id] !== false })),
      prefs
    },
    { status: 200, headers: { ...headers, "Cache-Control": "no-store" } }
  );
}

async function handleKnowledgePost(headers, body) {
  const prefs = await loadKnowledgePrefs();
  if (body?.packs && typeof body.packs === "object") {
    for (const k of ["cybersecurity", "senior_dev", "live_news", "french_curriculum"]) {
      if (typeof body.packs[k] === "boolean") prefs.packs[k] = body.packs[k];
    }
  }
  if (typeof body?.packId === "string" && typeof body?.enabled === "boolean") {
    if (["cybersecurity", "senior_dev", "live_news", "french_curriculum"].includes(body.packId)) {
      prefs.packs[body.packId] = body.enabled;
    }
  }
  if (typeof body?.customNotes === "string") {
    prefs.customNotes = body.customNotes.slice(0, 6000);
  }
  await saveKnowledgePrefs(prefs);
  return Response.json(
    {
      ok: true,
      packs: KNOWLEDGE_PACK_CATALOG.map((p) => ({ ...p, enabled: prefs.packs[p.id] !== false })),
      prefs
    },
    { status: 200, headers }
  );
}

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
  const scope = new URL(request.url).searchParams.get("scope") || "";
  if (scope === "connectors") return handleConnectorsGet(headers);
  if (scope === "knowledge") return handleKnowledgeGet(headers);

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

  const scope = new URL(request.url).searchParams.get("scope") || "";
  if (scope === "connectors") return handleConnectorsPost(headers, body);
  if (scope === "knowledge") return handleKnowledgePost(headers, body);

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
