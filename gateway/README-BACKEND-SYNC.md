# Synchronisation complète du backend Vercel (`orbe-gateway`)

Ce dossier `gateway/` contient :
- Les fichiers déjà complets et patchés :
  - `package.json`
  - `vercel.json` (incluant `/icon-512.png` et `/icon-maskable-512.png`)
  - `public/manifest.json`, `public/sw.js`, `public/icon.svg`, `public/icon-512.png`, `public/icon-maskable-512.png`
  - `api/health.mjs`
  - `api/v1/models.mjs`
  - `api/downloads/[file].mjs` (**patché** : support `HEAD`, `Content-Length`, redirection `302` vers GitHub Releases `kyka09/orbeai` pour les binaires > 3,8 Mo / absents du Blob, profil iOS `inline`, fusion métadonnées Blob + GitHub Releases)

## Fichiers backend restant à rapatrier depuis votre poste d'origine ou via l'API Vercel

L'outil MCP Vercel tronque les fichiers de déploiement dépassant ~1,5 Ko. Les 15 fichiers serveur suivants du déploiement `dpl_FPG96Kivqzq1W3bcZ2xM7g8uSmYQ` doivent être importés avant de redéployer `gateway/` sur Vercel (afin de ne pas écraser les routes Chat/Auth/Workspace/Media) :

- `api/auth/[action].mjs`
- `api/chat.mjs`
- `api/control/[action].mjs`
- `api/conversations/[id].mjs`
- `api/conversations/index.mjs`
- `api/media.mjs`
- `api/v1/chat/completions.mjs`
- `api/workspace/[action].mjs`
- `lib/auth.mjs`
- `lib/media.mjs`
- `lib/router.mjs`
- `lib/store.mjs`
- `lib/usage.mjs`
- `lib/websearch.mjs`
- `lib/workspace.mjs`

### Import en 1 commande

Depuis une machine connectée à Vercel (ou avec un token Vercel dans `VERCEL_TOKEN`) :

```bash
VERCEL_TOKEN="<votre_token_vercel>" ./scripts/pull-vercel-gateway.sh
```

Puis publiez les fichiers mis à jour :

```bash
cd gateway && vercel --prod
```

Et uploadez `web/index.html`, `web/public/icon-512.png` et `web/public/icon-maskable-512.png` vers le stockage Blob (`POST /api/downloads/<fichier>` avec votre session admin).
