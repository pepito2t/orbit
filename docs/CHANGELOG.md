# Changelog

## Phase 1 — Shell keyboard-first

Démo (`pnpm dev`) :

1. `⌘K` → « Créer des données de démo » (en dev) remplit le workspace.
2. Rail d'icônes à gauche, sidebar du module (récents, bouton Nouveau), liste groupée par temps et aperçu.
3. `g h` / `g m` / `g d` / `g t` changent de module ; `j`/`k` naviguent ; `Entrée` ouvre ; `⇧Entrée` ouvre dans un nouveau split.
4. `⌘\` crée un split, `⇧H` / `⇧L` changent de split, `⌥[` / `⌥]` reculent et avancent dans l'historique du split, `⇧Esc` maximise, `⌘Esc` ferme. La disposition est conservée au redémarrage.
5. `⌘K` ouvre la palette : recherche floue dans les commandes et par titre dans tous les blocks.
6. `c` crée un doc ou une tâche selon le module, `?` affiche tous les raccourcis.

Livré :

- Registre de raccourcis (séquences, suspension dans les champs et dialogues), palette, aide générée (ADR 0005).
- Modèle de splits pur et persistant (ADR 0006).
- Commandes `list_blocks`, `search_blocks`, `get_block`, `create_block`.
- Couleurs par type de block (contraste vérifié), icônes Lucide, barre de titre intégrée sur macOS.
- Test de parcours clavier de bout en bout.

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
