# 0010 — Serveur MCP intégré

- Statut : accepté
- Date : 2026-12-07

## Contexte

Claude (Code, Desktop) et d'autres clients MCP (opencode…) doivent pouvoir lire et écrire dans le workspace dès maintenant, sans attendre la phase IA.

## Décision

- **Même binaire** : `orbit-desktop --mcp --db <chemin d'orbit.db>` lance un serveur MCP sur stdio au lieu de la fenêtre. Rien d'autre à installer ; Réglages → Claude (MCP) affiche la commande `claude mcp add` et le bloc `mcpServers` exacts, avec les chemins de cet appareil.
- **Crate `orbit-mcp`** (SDK officiel `rmcp` 3, sans ses features par défaut pour ne pas ramener `chrono`). Les logs vont sur stderr, sans couleurs : stdout porte le protocole.
- **Outils** : `search_blocks`, `read_block`, `list_tasks`, `create_task`, `update_task`, `create_doc`, `append_to_doc`. Aucune suppression. Les erreurs reviennent au modèle en texte actionnable (valeurs autorisées, format de date).
- **Mêmes règles que l'app** : les opérations (créer une tâche « à faire », fermer une tâche qui pose `done_at`, résumés) vivent dans `orbit_store::workspace`, appelées par les commandes Tauri comme par le serveur MCP.
- **Corps de doc écrit par MCP** : Markdown sans snapshot Loro ; l'app reconstruit l'état de l'éditeur à la prochaine ouverture. Pour une note de coffre, `append_to_doc` ajoute du texte au fichier sans réécrire le reste.
- **Mentions** : le modèle écrit `[Titre](orbit://block/<id>)`, ce qui crée le lien et le backlink.
- **Deux processus, une base** : SQLite en WAL. Une migration ajoute un compteur `change_counter` incrémenté par trigger à chaque écriture. L'app le lit toutes les 1,5 s et rafraîchit l'UI quand quelqu'un d'autre a écrit ; ses propres écritures sont marquées « vues » pour ne pas rafraîchir deux fois.
- Le serveur refuse de démarrer si la base n'existe pas (pas de workspace vide créé par erreur).

## Conséquences

- Si un doc Orbit est ouvert dans l'éditeur pendant que Claude y ajoute du texte, l'enregistrement suivant de l'éditeur l'emporte : fermer le doc avant de demander à Claude d'y écrire.
- Windows : une app GUI lancée par un client MCP hérite des pipes stdio ; à vérifier en CI quand elle tournera.
