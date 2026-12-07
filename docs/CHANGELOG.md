# Changelog

## Phase 0 — Fondations

Démo :

1. `pnpm install && pnpm dev` ouvre la fenêtre Orbit : sidebar (modules avec raccourcis à venir), liste virtualisée de 10 000 éléments, panneau de détail.
2. Dans la liste : `j`/`k` ou flèches pour naviguer, `Home`/`End`, `Entrée` ouvre un dialogue (`Esc` le ferme et rend le focus à la liste).
3. Le bouton **Actions** ouvre un menu clavier avec raccourcis affichés à droite.
4. L'onglet **Workspace** affiche le résultat de la commande typée `workspace_stats`, lue dans `orbit.db` (SQLite WAL, migrations appliquées au démarrage).
5. Le bouton **Thème** en bas de la sidebar bascule clair/sombre ; le choix est conservé au redémarrage.

Livré :

- Workspace Cargo (8 crates) + pnpm, CI GitHub Actions 3 OS (lint, tests, `tauri build`, smoke launch Linux).
- `orbit-core` : `Block`, `Link`, `Tag`, `Property` + ports ; `orbit-store` : adapter SQLite.
- IPC typé tauri-specta, bindings vérifiés en CI.
- Thème tokens clair/sombre, composants `List`, `Kbd`, `Pill`, `Tabs`, `Menu`, `Dialog`.
- ADR 0001 à 0004.
