/** French texts for messages that come from the Rust side (errors shown in the app). */
export const FR_RUST: Readonly<Record<string, string>> = {
  'Copy the "Client ID" of your GitHub OAuth App.':
    "Copie le « Client ID » de ton OAuth App GitHub.",
  "Sign-in cancelled.": "Connexion annulée.",
  "The code expired: start again.": "Le code a expiré : recommence.",
  "Access denied on GitHub.": "Accès refusé sur GitHub.",
  "GitHub unreachable: check your internet connection.":
    "GitHub injoignable : vérifie ta connexion internet.",
  "GitHub refused the sign-in: check the Client ID and that Device Flow is enabled in the OAuth App.":
    "GitHub a refusé la connexion : vérifie le Client ID et que Device Flow est activé dans l'OAuth App.",
  "Enter the GitHub Client ID first.": "Renseigne d'abord le Client ID GitHub.",
  "GitHub Client ID missing.": "Client ID GitHub manquant.",
  "No sign-in in progress.": "Aucune connexion en cours.",
  "This request no longer awaits an answer.": "Cette demande n'attend plus de réponse.",
  "Unknown conversation.": "Conversation inconnue.",
  "The agent is still answering: stop it first.": "L'agent répond encore : arrête-le d'abord.",
  "Name and model are required.": "Nom et modèle sont requis.",
  "An https address is required (or a server on this computer).":
    "Adresse https requise (ou un serveur sur cet ordinateur).",
  "Key refused by the provider.": "Clé refusée par le fournisseur.",
  "Type the API key again: the saved one belongs to another address.":
    "Retape la clé API : celle enregistrée appartient à une autre adresse.",
  "This conversation is too long: branch from an earlier answer or continue in a new chat.":
    "Cette conversation est trop longue : pars d'une réponse antérieure ou continue dans une nouvelle conversation.",
  "Provider removed": "Fournisseur supprimé",
  "Choose a provider in Settings.": "Choisis un fournisseur dans les Réglages.",
  "Write a message first.": "Écris d'abord un message.",
  "The agent is still replying: wait or stop it.": "L'agent répond encore : attends ou arrête-le.",
  "Stopped: too many steps for a single message.": "Arrêté : trop d'étapes pour un seul message.",
  "The coding agent reached its turn limit.": "L'agent de code a atteint sa limite de tours.",
  "Internal error: see the logs.": "Erreur interne : voir les journaux.",
  "Conversation not found.": "Conversation introuvable.",
  "This conversation's provider was removed.":
    "Le fournisseur de cette conversation a été supprimé.",
  "API key missing: see Settings › AI.": "Clé API manquante : voir Réglages › IA.",
  "Stopped.": "Arrêté.",
  "The calendar needs a Google sign-in.": "Le calendrier demande une connexion Google.",
  "Calendar permission missing: reconnect Google.":
    "Autorisation calendrier manquante : reconnecte Google.",
  'Enable "Google Calendar API" in your Google Cloud project.':
    "Active « Google Calendar API » dans ton projet Google Cloud.",
  "Google session expired, will retry soon.": "Session Google expirée, nouvel essai bientôt.",
  "Google Calendar unreachable.": "Google Agenda injoignable.",
  "Google Calendar error.": "Erreur de Google Agenda.",
  Now: "Maintenant",
  "Invalid date.": "Date invalide.",
  "Invalid dates.": "Dates invalides.",
  "The end is before the start.": "La fin précède le début.",
  "The end must be after the start.": "La fin doit suivre le début.",
  "Give the event a title.": "Donne un titre à l'événement.",
  "Invalid repeat rule.": "Répétition invalide.",
  "Offline: the event wasn't saved.": "Hors ligne : l'événement n'a pas été enregistré.",
  "This event no longer exists in Google Calendar.":
    "Cet événement n'existe plus dans Google Agenda.",
  "You aren't invited to this event.": "Tu n'es pas invité à cet événement.",
  "A guest address is invalid.": "Une adresse d'invité est invalide.",
  "Unknown time zone: a repeating event needs one.":
    "Fuseau horaire inconnu : un événement répété en a besoin.",
  "This calendar is read-only.": "Ce calendrier est en lecture seule.",
  "You can only edit your own events; reply to invitations instead.":
    "Seuls tes propres événements se modifient ; réponds aux invitations.",
  "This event doesn't repeat.": "Cet événement ne se répète pas.",
  "Rename the file in your vault: its name is the title.":
    "Renomme le fichier dans ton coffre : son nom est le titre.",
  "The title can't be empty.": "Le titre ne peut pas être vide.",
  "Drop the file again.": "Dépose le fichier à nouveau.",
  "Token refused: replace it in Settings.": "Jeton refusé : remplace-le dans les Réglages.",
  "Rate limit reached, will retry later.": "Limite d'appels atteinte, reprise plus tard.",
  "Use the instance's https:// address, without a user name or password in it.":
    "Utilise l'adresse https:// de l'instance, sans nom d'utilisateur ni mot de passe.",
  "Forge unreachable.": "Forge injoignable.",
  "Unexpected response from the forge.": "Réponse inattendue de la forge.",
  "Token not found: reconnect the account.": "Jeton introuvable : reconnecte le compte.",
  "Keychain unavailable.": "Trousseau inaccessible.",
  "The comment is empty.": "Le commentaire est vide.",
  "This block is neither an issue nor a PR.": "Ce block n'est ni une issue ni une PR.",
  "This repository isn't in Orbit.": "Ce dépôt n'est pas dans Orbit.",
  "This folder isn't a Git repository.": "Ce dossier n'est pas un dépôt Git.",
  "Git isn't installed on this computer.": "Git n'est pas installé sur cet ordinateur.",
  "The Git server isn't responding.": "Le serveur Git ne répond pas.",
  "SSH needs a key or an agent for this host: Orbit can't type a password.":
    "SSH a besoin d'une clé ou d'un agent pour cette machine : Orbit ne peut pas saisir de mot de passe.",
  "Couldn't reach the host over SSH.": "Impossible de joindre la machine en SSH.",
  "Not an SSH host: use an alias from your SSH config, or user@host.":
    "Ce n'est pas une machine SSH : utilise un alias de ta config SSH, ou user@machine.",
  "Only Linux and macOS hosts are supported.":
    "Seules les machines Linux et macOS sont prises en charge.",
  "This repository is on another machine: coding agents need a local copy.":
    "Ce dépôt est sur une autre machine : les agents de code ont besoin d'une copie locale.",
  "Path outside the repository.": "Chemin hors du dépôt.",
  "The file changed in the meantime: try again.": "Le fichier a changé entre-temps : réessaie.",
  "Invalid commit id.": "Identifiant de commit invalide.",
  "Invalid name.": "Nom invalide.",
  "Finish or abort the operation in progress first.":
    "Termine ou annule d'abord l'opération en cours.",
  "No merge, rebase, cherry-pick or revert in progress.":
    "Aucun merge, rebase, cherry-pick ou revert en cours.",
  "Only web addresses can be opened.": "Seules les adresses web s'ouvrent.",
  "Credentials not found: reconnect the account.":
    "Identifiants introuvables : reconnecte le compte.",
  "Google settings unreadable.": "Réglages Google illisibles.",
  'Google sign-in expired: click "Reconnect".':
    "Connexion Google expirée : clique « Reconnecter ».",
  "Google unreachable, will retry on the next sync.":
    "Google injoignable, nouvel essai à la prochaine synchro.",
  "The client secret is empty.": "Le code secret client est vide.",
  "Timed out: try again.": "Délai dépassé : réessaie.",
  "Access denied in Google.": "Accès refusé dans Google.",
  "Google didn't grant lasting access: remove Orbit from your Google account, then try again.":
    "Google n'a pas donné d'accès durable : retire Orbit de ton compte Google puis réessaie.",
  "Credentials refused by the server.": "Identifiants refusés par le serveur.",
  "Encrypted connection failed (TLS).": "Connexion chiffrée impossible (TLS).",
  "Unencrypted connection refused.": "Connexion non chiffrée refusée.",
  "The outgoing server (SMTP) refused the connection.":
    "Le serveur d'envoi (SMTP) a refusé la connexion.",
  "IMAP server error.": "Erreur du serveur IMAP.",
  "Local error during sync.": "Erreur locale pendant la synchronisation.",
  "Sync took too long, will retry later.": "Synchronisation trop longue, réessai plus tard.",
  "Invalid address.": "Adresse invalide.",
  "Add at least one recipient.": "Ajoute au moins un destinataire.",
  "This block isn't a conversation.": "Ce block n'est pas une conversation.",
  "Due today": "Échéance aujourd'hui",
  Overdue: "Échéance dépassée",
  "System notifications are working.": "Les notifications système fonctionnent.",
  "Session expired: sign in with GitHub again.": "Session expirée : reconnecte-toi avec GitHub.",
  "Sync server unreachable.": "Serveur de synchronisation injoignable.",
  "Signed in as another GitHub account.": "Connecté avec un autre compte GitHub.",
  "Unexpected server response.": "Réponse inattendue du serveur.",
  "The server address must start with https://.":
    "L'adresse du serveur doit commencer par https://.",
  "Drop a folder, not a file.": "Dépose un dossier, pas un fichier.",
  "This folder is already a vault.": "Ce dossier est déjà un coffre.",
  "The provider refused to answer.": "Le fournisseur a refusé de répondre.",
  "Reply cut off (length limit).": "Réponse coupée (limite de longueur).",
  "Cancelled: the app was closed before the reply.":
    "Annulé : l'app a été fermée avant la réponse.",
  "No changed line selected.": "Aucune ligne modifiée sélectionnée.",
  "The commit message is empty.": "Le message de commit est vide.",
  "Detached HEAD: nothing to push.": "HEAD détachée : rien à pousser.",
  " (conflict)": " (conflit)",
  "Attachments are limited to 25 MB in total.":
    "Les pièces jointes sont limitées à 25 Mo au total.",
  "Only files can be attached, not folders.":
    "Seuls des fichiers peuvent être joints, pas des dossiers.",
  "A file for the agent is limited to 100 KB.": "Un fichier pour l'agent est limité à 100 Ko.",
  "Files for the agent are limited to 300 KB in total.":
    "Les fichiers pour l'agent sont limités à 300 Ko au total.",
  "Only text files can go to the agent.": "Seuls des fichiers texte peuvent aller à l'agent.",
  "Files go to the agent in Chat mode only: coding agents read the repository themselves.":
    "Les fichiers vont à l'agent en mode Chat uniquement : les agents de code lisent le dépôt eux-mêmes.",
  "Files in a doc are limited to 50 MB.": "Les fichiers d'un doc sont limités à 50 Mo.",
  "Only images are shown in a doc.": "Seules les images s'affichent dans un doc.",
  "Image too large to show here.": "Image trop lourde pour s'afficher ici.",
  "This folder holds Orbit's notes folder, or is inside it.":
    "Ce dossier contient le dossier de notes d'Orbit, ou se trouve dedans.",
  "The notes folder can't be removed.": "Le dossier de notes ne peut pas être retiré.",
  "Pick a folder outside the notes folder.": "Choisis un dossier hors du dossier de notes.",
  "A folder with that name is already there. Pick another place.":
    "Un dossier de ce nom existe déjà à cet endroit. Choisis un autre emplacement.",
  "That place is inside a vault, or contains one. Pick another folder.":
    "Cet emplacement est dans un coffre, ou en contient un. Choisis un autre dossier.",
  "Pick a folder on the same disk as the notes folder.":
    "Choisis un dossier sur le même disque que le dossier de notes.",
  "Invalid reminder time.": "Heure de rappel invalide.",
  "The file date is missing.": "La date du fichier manque.",
  "This account has no such folder.": "Ce compte n'a pas ce dossier.",
  "Unknown language.": "Langue inconnue.",
  "This notification comes from Orbit itself.": "Cette notification vient d'Orbit lui-même.",
  "Unknown menu bar icon.": "Icône de barre des menus inconnue.",
  "Couldn't change the menu bar icon.": "Impossible de changer l'icône de la barre des menus.",
  "A vault with this folder name exists: rename the folder first.":
    "Un coffre porte déjà ce nom de dossier : renomme d'abord le dossier.",
  "Type a @username, or a phone number with its country code.":
    "Tape un @nom d'utilisateur, ou un numéro de téléphone avec l'indicatif du pays.",
  "Nobody on Telegram has this username or number.":
    "Personne sur Telegram n'a ce nom d'utilisateur ni ce numéro.",
  "Type a phone number with its country code, like +41 79 123 45 67.":
    "Tape un numéro de téléphone avec l'indicatif du pays, par exemple +41 79 123 45 67.",
  "This number isn't on WhatsApp.": "Ce numéro n'est pas sur WhatsApp.",
  "This chat can't be opened.": "Cette discussion ne peut pas être ouverte.",
  "Couldn't open the app. Is it installed?": "Impossible d'ouvrir l'app. Est-elle installée ?",
  "This provider has no fast model.": "Ce fournisseur n'a pas de modèle rapide.",
  "This message is still being filed in Sent. Try again in a moment.":
    "Ce message est en cours de classement dans Envoyés. Réessayez dans un instant.",
  "This message has no one-click unsubscribe.":
    "Ce message ne propose pas de désabonnement en un clic.",
  "The sender's server could not be reached.": "Le serveur de l'expéditeur est injoignable.",
  "The sender's server refused to unsubscribe you.":
    "Le serveur de l'expéditeur a refusé le désabonnement.",
  "Unknown answer.": "Réponse inconnue.",
  "This invitation can't be answered any more.": "On ne peut plus répondre à cette invitation.",
};
