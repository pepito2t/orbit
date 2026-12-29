/** French texts for note folders on another machine, over SSH (ADR 0069). */
export const FR_REMOTE_FOLDERS: Readonly<Record<string, string>> = {
  "Notes stay plain .md files. Local folders are read in place, remote ones over SSH: nothing is copied onto this Mac.":
    "Les notes restent de simples fichiers .md. Les dossiers locaux sont lus sur place, les distants en SSH : rien n'est copié sur ce Mac.",
  "Notes stay plain .md files. Local folders are read in place, remote ones over SSH: nothing is copied onto this device.":
    "Les notes restent de simples fichiers .md. Les dossiers locaux sont lus sur place, les distants en SSH : rien n'est copié sur cet appareil.",
  Reveal: "Afficher",
  "Add remote folder…": "Ajouter un dossier distant…",
  "Watch for changes": "Suivre les modifications",
  "New and edited files show up within a second":
    "Les fichiers nouveaux ou modifiés apparaissent en une seconde",
  "Couldn't remove this folder.": "Impossible de retirer ce dossier.",
  "Couldn't change watching.": "Impossible de changer le suivi.",
  "Couldn't show this folder.": "Impossible d'afficher ce dossier.",
  "{host} · SSH": "{host} · SSH",
  "Remove folder {name}": "Retirer le dossier {name}",
  "Stop watching": "Arrêter le suivi",
  "Remove this folder?": "Retirer ce dossier ?",
  "Nothing changes on the server, and its repo stays in Forges.":
    "Rien ne change sur le serveur, et son dépôt reste dans Forges.",
  Connected: "Connecté",
  "Connected over SSH": "Connecté en SSH",
  "Remote folder": "Dossier distant",
  host: "hôte",
  path: "chemin",
  repo: "dépôt",
  "git repository found, added to Forges as {name}":
    "dépôt git trouvé, ajouté à Forges sous {name}",
  "git runs on the server": "git tourne sur le serveur",
  "Open in Forges": "Ouvrir dans Forges",
  "Test connection": "Tester la connexion",
  "New remote folder": "Nouveau dossier distant",
  "Read over SSH · nothing is cloned on this Mac": "Lu en SSH · rien n'est cloné sur ce Mac",
  "Read over SSH · nothing is cloned on this device":
    "Lu en SSH · rien n'est cloné sur cet appareil",
  "Orbit opens one SSH session and reads the folder in place. Files stay on the server; the key never leaves the macOS keychain.":
    "Orbit ouvre une session SSH et lit le dossier sur place. Les fichiers restent sur le serveur ; la clé ne quitte jamais le trousseau macOS.",
  "Orbit opens one SSH session and reads the folder in place. Files stay on the server; the key never leaves your SSH agent.":
    "Orbit ouvre une session SSH et lit le dossier sur place. Les fichiers restent sur le serveur ; la clé ne quitte jamais ton agent SSH.",
  Port: "Port",
  "alias or user@host": "alias ou user@hôte",
  "Saved host in your SSH config": "Hôte enregistré dans ta config SSH",
  "Git or Markdown, both work": "Git ou Markdown, les deux marchent",
  "in keychain": "dans le trousseau",
  "not in keychain": "pas dans le trousseau",
  "in SSH agent": "dans l'agent SSH",
  "not in SSH agent": "pas dans l'agent SSH",
  "Key accepted. .git found in {path}: the repository will also appear in Forges as {name}.":
    "Clé acceptée. .git trouvé dans {path} : le dépôt apparaîtra aussi dans Forges sous {name}.",
  "Key accepted. {path} is ready to add.": "Clé acceptée. {path} est prêt à être ajouté.",
  "Test the connection before adding": "Teste la connexion avant d'ajouter",
  Test: "Tester",
  "Add folder": "Ajouter le dossier",
  "There's no folder at this path on that host.":
    "Il n'y a pas de dossier à ce chemin sur cette machine.",
  "This server needs GNU find (Linux).": "Ce serveur a besoin de GNU find (Linux).",
  "This folder is already in Orbit.": "Ce dossier est déjà dans Orbit.",
  "This vault isn't in Orbit.": "Ce coffre n'est pas dans Orbit.",
  "This folder is on a server over SSH: Orbit opens and edits its notes, but can't do this there yet.":
    "Ce dossier est sur un serveur en SSH : Orbit ouvre et modifie ses notes, mais ne sait pas encore faire ça là-bas.",
  "This note isn't UTF-8 text.": "Cette note n'est pas du texte UTF-8.",
  "Folder path": "Chemin du dossier",
};
