# 0014 — Synchronisation multi-appareils

- Statut : accepté
- Date : 2026-12-07

## Contexte

Phase 3 : plusieurs appareils, hors ligne d'abord, un serveur auto-hébergé (Dokploy). SQLite local reste la référence ; le serveur ne fait que stocker, ordonner et autoriser.

## Décisions

- **Comptes** : connexion GitHub obligatoire (écran d'accueil, device flow, aucun secret dans l'app). Le serveur vérifie que le jeton a été émis pour **l'OAuth App d'Orbit** (`POST /applications/{client_id}/token`, avec le secret côté serveur), puis crée ou retrouve l'utilisateur par son id GitHub.
- **Sessions** : jeton d'accès JWT HS256 de 10 min (audience `orbit-sync`), jeton de rafraîchissement opaque, stocké haché (SHA-256), à usage unique. Le réutiliser révoque toute la famille (vol présumé). La déconnexion révoque côté serveur. L'utilisateur vient toujours du jeton, jamais de la requête.
- **Enregistrements** : `(entité, clé)` → champs JSON. Entités : block, property, tag, block_tag, link, doc, vault_note. Restent sur l'appareil : le mail (chaque appareil le lit depuis son serveur), `block_reads`, notifications, réglages, coffres en tant que blocks.
- **Suivi local** : des triggers SQLite remplissent `sync_outbox` (avec un compteur de version, pour ne pas perdre une modification faite pendant un envoi). Pendant l'application d'un pull, `sync_applying` les rend muets : rien n'est renvoyé en écho. Les données d'avant la migration sont mises en file une fois.
- **Ordre et conflits** : pas d'horloge murale. Le serveur numérote (séquence Postgres) dans l'ordre d'arrivée, sous un verrou par utilisateur, pour qu'un pull ne saute jamais un changement en cours d'écriture. Règle :
  - champ par champ, **le dernier envoyé gagne** (seuls les champs modifiés depuis l'état convenu sont envoyés) ;
  - **une suppression gagne sur une modification simultanée** ; une recréation explicite (envoi complet) la fait revenir ;
  - **docs** : CRDT Loro. Le serveur refuse un envoi construit sur une version périmée ; le client tire, fusionne (`loro` en Rust lit les snapshots du JS), renvoie. Aucune modification perdue. Un doc ouvert importe la nouvelle version dans son CRDT : le texte tapé reste.
  - un doc écrit en Markdown seul (Claude via MCP) n'est jamais remplacé : il attend que l'éditeur reconstruise son CRDT, puis fusionne.
  - **tags** : uniques par nom ; deux créations du même nom se fondent dans celui au plus petit id, partout.
  - les liens vers un block non synchronisé (mail) ne partent pas.
- **Coffres (Orbit Cloud)** : chaque appareil garde ses fichiers `.md` ; le texte passe par le serveur (même règle que les docs : version vérifiée). Un fichier modifié des deux côtés n'est jamais écrasé : l'autre version arrive à côté, « Note (conflit).md ». Supprimé ailleurs : déplacé dans `.trash/` du coffre (convention Obsidian). Un coffre est reconnu par son nom ; un appareil qui le monte pour la première fois récupère toutes ses notes. Les chemins venant du serveur sont validés (relatifs, sans `..`, sans dossier caché, `.md`) : rien ne s'écrit hors du coffre.
- **Identité de synchro** : le serveur renvoie l'id de sa base (`instance`) avec chaque session. L'état convenu (bases, alias de tags, curseur) appartient au couple instance + utilisateur ; s'il change (autre serveur, base effacée, autre compte GitHub), il est remis à zéro et tout est renvoyé en entier.
- **Taille des envois** : lots de 8 Mo au plus (le serveur accepte 16 Mo) ; un élément plus gros reste en attente, signalé dans les logs.
- **Sans serveur configuré**, rien ne change : l'app fonctionne seule.
- **Serveur** : Axum + Postgres, limites de débit (auth plus stricte), corps ≤ 16 Mo, en-têtes de sécurité, pas de CORS (aucun navigateur client), secrets par variables d'environnement, image distroless non-root.

## Limites

- Le crate `loro` tire `heapless`, signalé « unsound » par RustSec sur des API (`SortedLinkedList::zeroize`, `Deque` via `TryFrom`) que Loro n'utilise a priori pas ; à surveiller.
- Un autre utilisateur GitHub sur le même appareil voit l'espace local existant et le synchronise vers son compte : à trancher (espaces séparés par utilisateur ou non).

- Les mentions `orbit://` vers une note de coffre ne suivent pas d'un appareil à l'autre (les ids de block des notes sont propres à chaque appareil ; les wikilinks, eux, marchent).
- Après une fusion de doc, la copie Markdown (recherche, MCP) reste celle de l'appareil jusqu'au prochain enregistrement par l'éditeur.
- Chaque passe relit la liste des fichiers des coffres ; seuls les fichiers dont la date a changé sont relus.
