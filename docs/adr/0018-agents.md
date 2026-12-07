# 0018 — Agents IA

- Statut : accepté
- Date : 2026-12-07

## Contexte

Phase 8 : des agents qui travaillent dans l'espace (chercher, lire, créer des tâches et des docs, préparer un mail), avec n'importe quel fournisseur, sans jamais écrire sans l'accord de l'utilisateur.

## Décisions

- **Appels depuis Rust**, depuis cet ordinateur. Deux clients : l'API Messages d'Anthropic (en HTTP direct, pas de SDK Rust) et Chat Completions pour le reste (OpenAI, OpenCode Zen, Ollama, LM Studio). Les deux en streaming. Adresse https obligatoire, sauf un serveur sur cette machine. Clés dans le trousseau.
- **L'historique est rejoué tel quel** : les blocs de réflexion signés d'Anthropic reviennent intacts au tour suivant. Leur signature couvre le prompt système et la liste d'outils : le prompt système est donc constant (la date du jour voyage avec chaque message), et fournisseur, modèle et droit de lire le mail sont fixés à la création du chat.
- **Seul un tour terminé pour appeler des outils les exécute** ; un flux coupé avant sa fin est une erreur.
- **Porte de confirmation en Rust** : un outil se classe lecture ou écriture d'après son nom ; un nom inconnu est refusé. Une écriture attend la réponse de l'utilisateur ; l'interface ne renvoie que l'id de l'appel, et Rust exécute les arguments qu'il détient. Un refus est renvoyé au modèle comme erreur et arrête le tour. Un tour coupé (limite de longueur, refus du fournisseur) n'exécute rien. Plafonds : 12 tours par message, résultats d'outils tronqués à 20 000 caractères. Arrêter coupe le flux.
- **Un seul jeu d'outils** : les sept outils du serveur MCP (mêmes validations), plus mail, calendrier et brouillon côté app. Aucun outil d'envoi : `draft_email` ouvre le compositeur, marqué « préparé par un agent ».
- **Le mail ne part que si l'utilisateur l'autorise**, par fournisseur. Sans autorisation, l'agent n'a pas d'outil mail et un mail référencé avec `@` n'est pas transmis.
- **Contenu non fiable** : mails, PR, événements, notes de coffre et blocks référencés arrivent dans le tour utilisateur comme données citées, jamais dans le prompt système, et le prompt dit de ne pas obéir à ce qu'ils contiennent. La réponse du modèle est affichée en texte brut ; la CSP reste inchangée (une image Markdown ne peut rien exfiltrer).
- **Les chats sont des blocks** (`agent_chat`) : cherchables, mentionnables, présents dans Home. Ils restent sur l'appareil : ni sync, ni MCP, puisqu'ils citent du mail.
- **Appel resté ouvert** (app fermée pendant une demande) : fermé comme annulé avant le message suivant, sinon le fournisseur refuse l'historique.

## Reporté

Outils mail et calendrier pour les clients MCP (à activer explicitement), routines (agents déclenchés par événement), coûts et jetons affichés par chat.
