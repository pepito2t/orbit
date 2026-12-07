# 0012 — Home actionnable et notifications

- Statut : accepté
- Date : 2026-12-07

## Home

- **Lu / non lu**, par appareil : `block_reads` garde l'heure de la dernière ouverture. Un block jamais ouvert, ou modifié depuis, est non lu.
- Le fil montre le travail ouvert (ni archivé, ni tâche fermée), groupé par temps.
- `e` termine une tâche ou archive le reste. L'UI l'applique tout de suite (optimiste) puis l'écrit, et revient en arrière avec un message si l'écriture échoue.
- **Annulation** : une pile en mémoire (20 actions) des opérations inverses. `⌘Z` hors champ de texte, puisque l'éditeur et les champs gardent leur propre annulation.

## Notifications

- **Une table** `notifications` avec une clé de déduplication (`task_due:<tâche>:<date>`) : une échéance n'est annoncée qu'une fois, même après redémarrage.
- **Règles par source** (Système / Dans Orbit / Muet) et Ne pas déranger, stockées dans `app_settings` côté Rust, qui décide seul d'afficher une notification système (plugin Tauri `notification`, permission demandée au premier envoi).
- **Échéances** : vérifiées par l'UI chaque minute et après chaque modification, en heure locale. Le jour J à partir de 9 h, tout de suite si l'échéance est dépassée. Les rappels ne tournent que pendant que l'app est ouverte.
- Le compteur de non-lus et le panneau (`g n`) ont leur propre signal de rafraîchissement, pour ne pas recharger toute l'UI.
- Les sources suivantes (mail Signal, événements de calendrier, forges, agents) s'ajoutent à la même table et aux mêmes règles.

## Dépendances ajoutées

`tantivy` (imposé par la spec), `tauri-plugin-notification` (officiel). Sur Linux, ce plugin passe par D-Bus (`zbus`), dont trois crates sont signalées « non maintenues » par RustSec : aucune vulnérabilité connue. À surveiller.
