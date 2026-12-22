/** French texts for mail and calendar providers (Google, iCloud, IMAP, CalDAV), UI and Rust. */
export const FR_PROVIDERS: Readonly<Record<string, string>> = {
  "Gmail, Outlook, iCloud or any IMAP server":
    "Gmail, Outlook, iCloud ou n'importe quel serveur IMAP",
  "Google, Outlook, iCloud or any CalDAV server":
    "Google, Outlook, iCloud ou n'importe quel serveur CalDAV",
  "Sign in with Google": "Se connecter avec Google",
  "Other (IMAP)": "Autre (IMAP)",
  "Other (CalDAV)": "Autre (CalDAV)",
  "Add a calendar": "Ajouter un calendrier",
  "No calendars connected.": "Aucun calendrier connecté.",
  "Connect a calendar to see your agenda.": "Connecte un calendrier pour voir ton agenda.",
  "Open Calendar in Apps": "Ouvrir Calendrier dans Apps",
  "No editable calendar: connect one in Settings › Apps.":
    "Aucun calendrier modifiable : connectes-en un dans Réglages › Apps.",
  "“{title}” will also disappear from your calendar.":
    "« {title} » disparaît aussi de ton calendrier.",
  "Invitation: reply from the invitation email.":
    "Invitation : réponds depuis l'e-mail d'invitation.",
  "Its mail goes too. Nothing is deleted on the server.":
    "Son mail part aussi. Rien n'est supprimé sur le serveur.",
  "Passwords and sign-in tokens stay in your system keychain.":
    "Mots de passe et jetons de connexion restent dans le trousseau du système.",
  "Advanced: use your own Google Cloud client": "Avancé : utiliser ton propre client Google Cloud",
  "Orbit signs in with its own Google client. Use yours only if your organization requires it; accounts then reconnect once.":
    "Orbit se connecte avec son propre client Google. N'utilise le tien que si ton organisation l'exige ; les comptes se reconnectent alors une fois.",
  "Use Orbit's client": "Utiliser le client d'Orbit",
  Saved: "Enregistré",
  "Connect iCloud": "Connecter iCloud",
  "Create an app-specific password": "Créer un mot de passe pour app",
  "Apple Account address": "Adresse du compte Apple",
  "you@icloud.com": "toi@icloud.com",
  "App-specific password": "Mot de passe pour app",
  "Connect a mail account": "Connecter un compte mail",
  "Looking up the servers…": "Recherche des serveurs…",
  "Servers: {imap} and {smtp}": "Serveurs : {imap} et {smtp}",
  "Unknown provider: enter the servers from its help page.":
    "Fournisseur inconnu : indique les serveurs donnés par son aide.",
  "Connect a CalDAV calendar": "Connecter un calendrier CalDAV",
  "Password or app password": "Mot de passe ou mot de passe d'app",
  "Your own Google Cloud client": "Ton propre client Google Cloud",
  "Connect your mail": "Connecter ton mail",
  "Connect your calendar": "Connecter ton calendrier",
  "Google: one click": "Google : un clic",
  '"Sign in with Google", pick your account, accept. The same sign-in also brings your Google Calendar.':
    "« Se connecter avec Google », choisis ton compte, accepte. La même connexion apporte aussi ton Google Agenda.",
  '"Sign in with Google", pick your account, accept. The same sign-in also brings your Gmail.':
    "« Se connecter avec Google », choisis ton compte, accepte. La même connexion apporte aussi ton Gmail.",
  "iCloud: an app-specific password": "iCloud : un mot de passe pour app",
  "On your Apple Account page, Sign-In and Security › App-Specific Passwords: create one named Orbit, then paste it with your address. It covers mail and calendars.":
    "Sur la page de ton compte Apple, Connexion et sécurité › Mots de passe pour app : crées-en un nommé Orbit, puis colle-le avec ton adresse. Il couvre le mail et les calendriers.",
  "Sign-In and Security": "Connexion et sécurité",
  "App-Specific Passwords": "Mots de passe pour app",
  "Apple Account": "Compte Apple",
  "Any other provider": "Tout autre fournisseur",
  "Your address and password: Orbit finds the servers by itself. If your provider requires it, use an app password.":
    "Ton adresse et ton mot de passe : Orbit trouve les serveurs tout seul. Si ton fournisseur l'exige, utilise un mot de passe d'app.",
  "Any CalDAV server": "N'importe quel serveur CalDAV",
  "Your address and password: Orbit finds the server of Fastmail, Yahoo, Infomaniak, mailbox.org and Posteo. For any other (Nextcloud…), its address goes under Advanced. Orbit finds the calendars.":
    "Ton adresse et ton mot de passe : Orbit trouve le serveur de Fastmail, Yahoo, Infomaniak, mailbox.org et Posteo. Pour tout autre (Nextcloud…), son adresse va sous Avancé. Orbit trouve les calendriers.",
  'Google address: use "Sign in with Google" above.':
    "Adresse Google : utilise « Se connecter avec Google » ci-dessus.",
  "iCloud address: use + iCloud above.": "Adresse iCloud : utilise + iCloud ci-dessus.",
  "Looks up the servers in Thunderbird's public database":
    "Cherche les serveurs dans la base publique de Thunderbird",
  "Your calendars appear in a few seconds.": "Tes calendriers apparaissent en quelques secondes.",
  "Waiting for Microsoft in your browser…": "En attente de Microsoft dans ton navigateur…",
  "Outlook sign-in failed.": "La connexion à Outlook a échoué.",
  "Advanced: use your own Microsoft application":
    "Avancé : utiliser ta propre application Microsoft",
  "Register an application in Microsoft Entra, then paste its application (client) ID. Outlook accounts then reconnect once.":
    "Enregistre une application dans Microsoft Entra, puis colle son ID d'application (client). Les comptes Outlook se reconnectent alors une fois.",
  "How to register it": "Comment l'enregistrer",
  "Microsoft application (client) ID": "ID d'application (client) Microsoft",
  "Outlook address: use + Outlook above.": "Adresse Outlook : utilise + Outlook ci-dessus.",
  "Outlook emails the guests about every change.":
    "Outlook prévient les invités par e-mail à chaque changement.",
  "Outlook tells the guests it is cancelled.": "Outlook prévient les invités de l'annulation.",
  "Add a Microsoft Teams video call": "Ajouter un appel vidéo Microsoft Teams",
  "Open in Outlook": "Ouvrir dans Outlook",
  "Outlook: one click": "Outlook : un clic",
  '"+ Outlook", sign in to Microsoft, accept: mail and calendar come together. For an outlook.com address, first turn on "Let devices and apps use IMAP" on outlook.com: Settings › Mail › Forwarding and IMAP. A work account may need its administrator\'s approval.':
    "« + Outlook », connecte-toi à Microsoft, accepte : le mail et le calendrier arrivent ensemble. Pour une adresse outlook.com, active d'abord « Autoriser les appareils et applications à utiliser IMAP » sur outlook.com : Paramètres › Courrier › Transfert et IMAP. Un compte professionnel peut demander l'accord de son administrateur.",

  // From Rust.
  'Outlook refused IMAP: turn on "Let devices and apps use IMAP" in Outlook.com (Settings › Mail › Forwarding and IMAP), or ask your administrator.':
    "Outlook a refusé IMAP : active « Autoriser les appareils et applications à utiliser IMAP » dans Outlook.com (Paramètres › Courrier › Transfert et IMAP), ou demande à ton administrateur.",
  "Outgoing mail (SMTP) is turned off for this mailbox: send without Bcc or large files, or ask your administrator to allow Authenticated SMTP.":
    "L'envoi (SMTP) est désactivé pour cette boîte : envoie sans Cci ni gros fichiers, ou demande à ton administrateur d'autoriser « SMTP authentifié ».",
  "Microsoft refused to send this message.": "Microsoft a refusé d'envoyer ce message.",
  "The server didn't answer: look in Sent before sending again.":
    "Le serveur n'a pas répondu : regarde dans Envoyés avant de renvoyer.",
  "Microsoft settings unreadable.": "Réglages Microsoft illisibles.",
  "Outlook sign-in isn't set up: reconnect Outlook in Settings › Apps.":
    "La connexion Outlook n'est pas configurée : reconnecte Outlook dans Réglages › Apps.",
  'Outlook sign-in expired: click "Reconnect".':
    "La connexion Outlook a expiré : clique sur « Reconnecter ».",
  "Microsoft unreachable, will retry on the next sync.":
    "Microsoft injoignable, nouvel essai à la prochaine synchronisation.",
  "Outlook sign-in isn't available in this build: use your own Microsoft application (Advanced).":
    "La connexion Outlook n'est pas disponible dans cette version : utilise ta propre application Microsoft (Avancé).",
  "Access denied by Microsoft. A work or school account may need its administrator's approval.":
    "Accès refusé par Microsoft. Un compte professionnel ou scolaire peut demander l'accord de son administrateur.",
  "Microsoft didn't grant lasting access: try again.":
    "Microsoft n'a pas accordé d'accès durable : réessaie.",
  "The application (client) ID looks like 00000000-0000-0000-0000-000000000000.":
    "L'ID d'application (client) ressemble à 00000000-0000-0000-0000-000000000000.",
  "This address is already connected with Outlook.":
    "Cette adresse est déjà connectée avec Outlook.",
  "Outlook session expired, will retry soon.": "Session Outlook expirée, nouvel essai bientôt.",
  "Outlook Calendar unreachable.": "Calendrier Outlook injoignable.",
  "Outlook Calendar error.": "Erreur du calendrier Outlook.",
  "The text of a Teams meeting holds its link: change the description in Outlook.":
    "Le texte d'une réunion Teams contient son lien : change la description dans Outlook.",
  "Outlook keeps one reminder per event: choose a single one.":
    "Outlook garde un seul rappel par événement : choisis-en un seul.",
  "Outlook can't repeat an event this way.":
    "Outlook ne peut pas répéter un événement de cette façon.",
  "The client ID ends with .apps.googleusercontent.com.":
    "L'identifiant client se termine par .apps.googleusercontent.com.",
  "Address, IMAP server and SMTP server are required.":
    "Adresse, serveur IMAP et serveur SMTP sont requis.",
  "Google sign-in isn't set up: reconnect Google in Settings › Apps.":
    "La connexion Google n'est pas configurée : reconnecte Google dans Réglages › Apps.",
  "Google sign-in isn't available in this build: use your own Google Cloud client (Advanced).":
    "La connexion Google n'est pas disponible dans cette version : utilise ton propre client Google Cloud (Avancé).",
  "Your Apple ID address and an app-specific password are required.":
    "L'adresse de ton identifiant Apple et un mot de passe pour app sont requis.",
  "Apple refused this password: create an app-specific password and paste it here.":
    "Apple a refusé ce mot de passe : crée un mot de passe pour app et colle-le ici.",
  "This address is already connected with Google.": "Cette adresse est déjà connectée avec Google.",
  "This address is already connected: remove it first.":
    "Cette adresse est déjà connectée : supprime-la d'abord.",
  "Server address, username and password are required.":
    "Adresse du serveur, identifiant et mot de passe sont requis.",
  "The calendar server refused the password.": "Le serveur de calendrier a refusé le mot de passe.",
  "Calendar server unreachable.": "Serveur de calendrier injoignable.",
  "No CalDAV calendars at this address.": "Aucun calendrier CalDAV à cette adresse.",
  "Calendar server error.": "Erreur du serveur de calendrier.",
  "No calendar for this account.": "Aucun calendrier pour ce compte.",
  "This event no longer exists on the server.": "Cet événement n'existe plus sur le serveur.",
  "This calendar server can't send your answer: reply from the invitation email.":
    "Ce serveur de calendrier ne peut pas transmettre ta réponse : réponds depuis l'e-mail d'invitation.",
};
