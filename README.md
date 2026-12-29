# Orbe AI (`kyka09/orbeai`)

Assistant IA personnel multi-modèles (Web PWA, Android, iOS, macOS, Windows) avec Projets, Notebooks, Plugins, Apprentissage et Panels Interactifs.

- **Application Web (production)** : https://orbeai-pro.vercel.app
- **Téléchargements & Releases** : https://github.com/kyka09/orbeai/releases/latest

## Téléchargements directs (toutes plateformes)

| Plateforme | Fichier | Lien direct |
|---|---|---|
| **Android** (APK signé) | `Orbe-Android.apk` | [Télécharger l'APK](https://github.com/kyka09/orbeai/releases/latest/download/Orbe-Android.apk) |
| **Android** (Projet Kotlin) | `Orbe-Android-Studio.zip` | [Télécharger le ZIP](https://github.com/kyka09/orbeai/releases/latest/download/Orbe-Android-Studio.zip) |
| **Windows** (Exécutable autonome .NET 8) | `Orbe-AI-Windows.exe` | [Télécharger l'EXE](https://github.com/kyka09/orbeai/releases/latest/download/Orbe-AI-Windows.exe) |
| **Windows** (Pack installeur 1 clic) | `Orbe-AI-Windows.zip` | [Télécharger le ZIP](https://github.com/kyka09/orbeai/releases/latest/download/Orbe-AI-Windows.zip) |
| **iOS** (Profil WebClip 1 clic Safari) | `Orbe-iOS.mobileconfig` | [Télécharger sur orbeai-pro](https://orbeai-pro.vercel.app/api/downloads/orbe-ios.mobileconfig) |
| **iOS** (App native SwiftUI IPA) | `Orbe-iOS.ipa` | [Télécharger l'IPA](https://github.com/kyka09/orbeai/releases/latest/download/Orbe-iOS.ipa) |
| **iOS / macOS** (Projet SwiftUI) | `Orbe-iOS-SwiftUI.zip` | [Télécharger le ZIP](https://github.com/kyka09/orbeai/releases/latest/download/Orbe-iOS-SwiftUI.zip) |
| **macOS** (App + OrbeBridge) | `Orbe-AI-macOS.dmg` | [Télécharger le DMG](https://github.com/kyka09/orbeai/releases/latest/download/Orbe-AI-macOS.dmg) |
| **macOS** (App SwiftUI universelle) | `Orbe-AI-macOS-SwiftUI.dmg` | [Télécharger le DMG](https://github.com/kyka09/orbeai/releases/latest/download/Orbe-AI-macOS-SwiftUI.dmg) |

## Structure du dépôt

- `web/` — Interface Web complète (`index.html`), manifest PWA (`manifest.json`), Service Worker (`sw.js`) et icônes (dont `icon-512.png` et `icon-maskable-512.png`).
- `apps/android/` — Application Android native Kotlin (WebView, `DownloadManager`, micro runtime, edge-to-edge Android 15, signature release).
- `apps/windows/` — Application Windows `.NET 8 / WebView2` single-file + scripts installeur/désinstalleur PowerShell & Batch + icône multi-résolution `OrbeAI.ico`.
- `apps/apple/` — Application native SwiftUI iOS & macOS (`project.yml` XcodeGen).
- `gateway/` — Configuration Vercel, routes patchées (`api/downloads/[file].mjs`, `api/health.mjs`, `api/v1/models.mjs`) et procédure de synchronisation des fichiers serveur restants (`gateway/README-BACKEND-SYNC.md`).
- `.github/workflows/build-releases.yml` — Pipeline CI/CD multi-plateforme (Android APK, Windows EXE/ZIP, iOS IPA/ZIP, macOS SwiftUI DMG).
