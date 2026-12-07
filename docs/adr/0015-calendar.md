# 0015 — Calendrier

- Statut : accepté
- Date : 2026-12-07

## Décisions

- **Google d'abord** (l'utilisateur est sur Gmail) : la connexion Google demande aussi `https://www.googleapis.com/auth/calendar`. Les permissions réellement accordées (l'écran de consentement permet d'en décocher) sont enregistrées par compte ; sans celle du calendrier, le module dit « reconnecte Google ». Microsoft et CalDAV viendront plus tard.
- **Événements hors des blocks** : tables `calendars` et `events`, par appareil. Ils n'entrent ni dans la synchro multi-appareils (chaque appareil lit Google) ni dans MCP.
- **Synchro par fenêtre** : toutes les 5 minutes, de J-7 à J+60, par calendrier affiché, remplacée d'un coup (ce que Google ne renvoie plus disparaît). Pas de `syncToken` : Google interdit de le combiner avec une fenêtre de dates. Les récurrences sont dépliées par l'API (`singleEvents`).
- **Temps** : événements datés en instants UTC ; journées entières gardées comme **dates** (fin exclusive), jamais converties en instants, sinon elles glissent d'un jour selon le fuseau.
- **Écriture** : en ligne seulement (message clair hors ligne). Création, modification et suppression des événements de l'utilisateur, avec invités, Google Meet, répétition, rappels, disponibilité, couleur et visibilité ; réponse aux invitations (oui / peut-être / non).
- **Invitations** : Google n'écrit aux invités que si l'utilisateur coche « Envoyer l'invitation » (sinon `sendUpdates=none`). Répondre à une invitation prévient l'organisateur.
- **Séries** : une modification, une réponse ou une suppression porte sur cette occurrence ou sur toute la série, au choix. Une série s'édite depuis la série elle-même (sa règle de répétition), pas depuis une occurrence.
- **Une modification ne change que ce que le formulaire change** : l'événement est relu avant d'être modifié. Les invités déjà présents gardent leur réponse et leur nom, une visibilité publique ou confidentielle reste telle quelle, les dates retirées d'une série (EXDATE) restent, un Meet existant n'est pas recréé.
- **Fuseau** : un événement répété part avec le fuseau IANA de l'utilisateur, exigé par Google pour répéter correctement au changement d'heure.
- **Rappels** : un worker Rust chaque minute, 10 minutes avant, dédupliqués par événement et heure de début. Jamais pour une journée entière, un événement refusé ou annulé, ni pour ce qui a déjà commencé (pas de rafale au démarrage). Règle Système / Dans Orbit / Muet dans les réglages.
- **Plusieurs comptes** : un sélecteur d'avatars (« Tous » ou un compte, `[` / `]`), le même que dans Mail.
