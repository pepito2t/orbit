# 0019 — Versions publiées et mises à jour

- Statut : accepté
- Date : 2026-12-08

## Décisions

- **Distribution** : GitHub Releases, construites par `tauri-apps/tauri-action` sur un tag `vX.Y.Z`. macOS universel (`.dmg`), Windows (NSIS), Linux (AppImage, `.deb`). macOS et Windows sur les runners GitHub (gratuits, dépôt public), Linux sur le runner auto-hébergé.
- **Aucun déclenchement sur `pull_request`** : le dépôt est public et le runner auto-hébergé exécuterait le code d'un fork.
- **Mises à jour in-app** : `tauri-plugin-updater` (vérifie la signature minisign de chaque paquet avec la clé publique de `tauri.conf.json`) et `tauri-plugin-process` (redémarrage après installation), avec leurs paquets JS. Quatre dépendances, une seule fonction : c'est le mécanisme officiel de Tauri, pas d'alternative plus légère qui vérifie les signatures.
- **Source de vérité** : `latest.json` de la dernière Release. La Release reste en brouillon jusqu'à ce que les trois plateformes y soient, pour que `releases/latest` ne pointe jamais sur une version incomplète.
- **Permissions** : updater et redémarrage pour la fenêtre principale seulement, pas pour l'agent détaché.
- **macOS non notarisé** : signature ad hoc ; le cask Homebrew retire la quarantaine. `auto_updates true` : l'app se met à jour elle-même, Homebrew ne la remplace qu'à la demande.
- **Contributeurs** (Réglages › À propos) : lus sans jeton depuis l'API GitHub, avatars convertis en `data:` côté Rust (la CSP n'autorise que les images locales). Bots et assistants IA exclus.

## Reporté

Notarisation Apple, signature Windows (Authenticode), canal bêta, notes de version dans la notification.
