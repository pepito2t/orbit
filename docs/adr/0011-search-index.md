# 0011 — Index de recherche

- Statut : accepté
- Date : 2026-12-07

## Décision

- **tantivy 0.27** (`orbit-search`), un index sur disque à côté de la base (`search-index/`). C'est un cache : s'il est illisible, il est recréé puis reconstruit depuis SQLite.
- **Analyse** : mots en minuscules sans accents (`Réunion` = `reunion`). Titre pondéré ×3 par rapport au corps.
- **Requêtes** sans parseur de syntaxe (aucune erreur possible sur une saisie) :
  - chaque mot doit correspondre ;
  - le dernier mot sert aussi de préfixe tant que l'utilisateur tape ;
  - `"…"` impose une phrase exacte.
  - Filtres : types, tags (au moins un / tous).
- **Indexation incrémentale par file d'attente SQL** : des triggers ajoutent à `index_queue` chaque block modifié (block, corps, tags, renommage de tag), quel que soit l'écrivain : l'app, la synchro de coffre ou le serveur MCP. L'app vide la file par lots de 500, tout de suite après ses propres écritures et sinon chaque seconde. Les blocks archivés sortent de l'index.
- Le « bus d'événements » prévu par la spec est porté par ces tables (`change_counter`, `index_queue`), parce qu'un bus en mémoire ne verrait pas les écritures du processus MCP.
- **Extraits** : passage du corps autour des correspondances. Les positions sont converties en unités UTF-16 pour le JavaScript, et l'UI construit le surlignage avec des nœuds texte, jamais du HTML.

## Mesure

`cargo bench -p orbit-search` indexe 50 000 blocks (titre + ~60 mots) puis lance 500 requêtes variées (mots, préfixes, phrases, filtres). Sur un Mac récent : indexation 0,2 s, **p95 = 4 ms**, max 6 ms, pour un budget de 50 ms. Le bench échoue si le p95 dépasse le budget.
