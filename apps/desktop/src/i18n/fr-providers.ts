/** French texts for mail and calendar providers (Google, iCloud, IMAP, CalDAV), UI and Rust. */
export const FR_PROVIDERS: Readonly<Record<string, string>> = {
  "Gmail, iCloud or any IMAP server": "Gmail, iCloud ou n'importe quel serveur IMAP",
  "Google, iCloud or any CalDAV server": "Google, iCloud ou n'importe quel serveur CalDAV",
  "Sign in with Google": "Se connecter avec Google",
  "Other (IMAP)": "Autre (IMAP)",
  "Other (CalDAV)": "Autre (CalDAV)",
  "Add a calendar": "Ajouter un calendrier",
  "No calendars connected.": "Aucun calendrier connecté.",
  "Calendar accounts": "Comptes de calendrier",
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
  "Passwords and Google tokens stay in your system keychain.":
    "Mots de passe et jetons Google restent dans le trousseau du système.",
  "Advanced: use your own Google Cloud client": "Avancé : utiliser ton propre client Google Cloud",
  "Orbit signs in with its own Google client. Use yours only if your organization requires it; accounts then reconnect once.":
    "Orbit se connecte avec son propre client Google. N'utilise le tien que si ton organisation l'exige ; les comptes se reconnectent alors une fois.",
  "This build has no Orbit Google client. Create an OAuth client of type “Desktop app” in Google Cloud with the scopes https://mail.google.com/ and Google Calendar, then publish the app.":
    "Cette version n'a pas de client Google Orbit. Crée un client OAuth de type « Application de bureau » dans Google Cloud avec les scopes https://mail.google.com/ et Google Agenda, puis publie l'application.",
  "Use Orbit's client": "Utiliser le client d'Orbit",
  Saved: "Enregistré",
  "Connect iCloud": "Connecter iCloud",
  "iCloud needs an app-specific password: create one for Orbit on your Apple Account page, then paste it here. It covers mail and calendars.":
    "iCloud demande un mot de passe pour app : crée-en un pour Orbit sur la page de ton compte Apple, puis colle-le ici. Il couvre le mail et les calendriers.",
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
  "The server address is in your provider's help (Fastmail, Nextcloud, Infomaniak…). Orbit finds the calendars itself.":
    "L'adresse du serveur est dans l'aide de ton fournisseur (Fastmail, Nextcloud, Infomaniak…). Orbit trouve les calendriers tout seul.",
  "Username or email address": "Identifiant ou adresse e-mail",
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
  "Outlook.com, Hotmail and Live no longer accept passwords in other apps: Orbit can't connect them yet.":
    "Outlook.com, Hotmail et Live n'acceptent plus de mot de passe dans les autres apps : Orbit ne peut pas encore les connecter.",
  "Looks up the servers in Thunderbird's public database":
    "Cherche les serveurs dans la base publique de Thunderbird",
  "Your calendars appear in a few seconds. g c to see them.":
    "Tes calendriers apparaissent en quelques secondes. g c pour les voir.",

  // From Rust.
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
