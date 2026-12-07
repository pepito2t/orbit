# 0002 — Stockage SQLite

- Statut : accepté
- Date : 2026-12-07

## Contexte

Local-first : toute la donnée vit dans une base SQLite par utilisateur (`<app_data_dir>/orbit.db`, bundle id `dev.orbit.workspace`).

## Décision

| Sujet | Choix | Raison |
|---|---|---|
| Accès | sqlx, requêtes à l'exécution (`query_as` + `FromRow`) | Pas de `DATABASE_URL` ni de `cargo sqlx prepare` en CI |
| Migrations | `migrations/NNNN_*.sql` embarquées via `sqlx::migrate!`, appliquées à l'ouverture | Versionnées, aucune étape manuelle |
| Mode | WAL, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout` 5 s | Lectures concurrentes pendant les écritures |
| Tables | `STRICT` ; jointures en `WITHOUT ROWID` | Types vérifiés par SQLite |
| UUID | `TEXT` (v7) | Lisible au debug ; v7 trie dans l'ordre de création |
| Dates | `INTEGER` en millisecondes Unix ; côté Rust `time::OffsetDateTime` (UTC), sérialisé en RFC 3339 | Tri et comparaison simples ; la précision sous la milliseconde est perdue. `chrono` écarté : non maintenu (RUSTSEC-2026-0543) |
| Propriétés | `value` = JSON tagué (`{"type":"number","value":3}`) | Typage géré par `PropertyValue` |
| Liens | PK `(source_block, target_block)` | Voir ci-dessous |

**Liens** : une seule ligne par paire source → cible. Re-mentionner la même cible remplace le `context` et garde `created_at`. Les backlinks sont donc dédupliqués dans le panneau References. Si la Phase 2 veut afficher plusieurs extraits pour une même paire, on migrera vers un id de substitution.

Suppression d'un block : `ON DELETE CASCADE` sur liens, tags et propriétés.

## Conséquences

- Les tests d'intégration tournent sur SQLite en mémoire (une connexion unique gardée ouverte, car chaque connexion `:memory:` est une base distincte).
- L'ouverture de la base se fait au `setup` Tauri, avant l'affichage de la fenêtre (quelques ms).
