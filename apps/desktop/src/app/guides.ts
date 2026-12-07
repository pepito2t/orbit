/** What a guide step shows: a small animated 3D scene. */
export type Scene =
  | { kind: "browser"; url: string; crumbs: string[]; button: string }
  | { kind: "key"; label: string }
  | { kind: "code"; code: string }
  | { kind: "folder"; files: string[] }
  | { kind: "terminal"; command: string }
  | { kind: "toggle"; label: string }
  | { kind: "done"; label: string };

export interface GuideStep {
  title: string;
  body: string;
  scene: Scene;
  links?: { label: string; url: string }[];
  copy?: { label: string; text: string };
}

export interface Guide {
  title: string;
  minutes: number;
  steps: GuideStep[];
}

const GOOGLE_SCOPES = "https://mail.google.com/\nhttps://www.googleapis.com/auth/calendar";

/** One guide per thing the user can connect, keyed like the Apps catalog. */
export const GUIDES: Record<string, Guide> = {
  orbit: {
    title: "Créer ton compte Orbit",
    minutes: 3,
    steps: [
      {
        title: "Une OAuth App sur GitHub",
        body: "Une seule fois : Orbit t'identifie avec GitHub. Crée une OAuth App nommée Orbit. Homepage et callback : http://localhost, ils ne servent pas.",
        scene: {
          kind: "browser",
          url: "github.com/settings/applications/new",
          crumbs: ["OAuth Apps", "New OAuth App"],
          button: "Register application",
        },
        links: [{ label: "Ouvrir GitHub", url: "https://github.com/settings/applications/new" }],
      },
      {
        title: "Active le Device Flow",
        body: "Coche « Enable Device Flow » puis enregistre. C'est ce qui permet de se connecter avec un simple code.",
        scene: { kind: "toggle", label: "Enable Device Flow" },
      },
      {
        title: "Colle le Client ID",
        body: "Copie le Client ID de l'app (aucun secret n'est nécessaire) et colle-le dans Orbit.",
        scene: { kind: "key", label: "Client ID" },
      },
      {
        title: "Entre le code",
        body: "« Continuer avec GitHub » affiche un code. Entre-le sur github.com/login/device, puis autorise Orbit.",
        scene: { kind: "code", code: "WDJB-MJHT" },
        links: [{ label: "github.com/login/device", url: "https://github.com/login/device" }],
      },
      {
        title: "Bienvenue",
        body: "Ce compte t'identifie et synchronise tes appareils. Il ne lit que ton profil et ton e-mail ; tes dépôts se lient à part, dans Réglages › Apps.",
        scene: { kind: "done", label: "Compte Orbit" },
      },
    ],
  },
  google: {
    title: "Connecter Google (Gmail et Agenda)",
    minutes: 6,
    steps: [
      {
        title: "Ton projet Google Cloud",
        body: "Orbit parle à Google avec ton propre projet : tes données ne passent par aucun serveur tiers. Crée un projet, le nom importe peu.",
        scene: {
          kind: "browser",
          url: "console.cloud.google.com",
          crumbs: ["Nouveau projet"],
          button: "Créer",
        },
        links: [
          { label: "Créer un projet", url: "https://console.cloud.google.com/projectcreate" },
        ],
      },
      {
        title: "Active Google Agenda",
        body: "Ouvre « Google Calendar API » et clique Activer. Le mail n'en a pas besoin : il passe par IMAP.",
        scene: {
          kind: "browser",
          url: "console.cloud.google.com/apis",
          crumbs: ["API et services", "Google Calendar API"],
          button: "Activer",
        },
        links: [
          {
            label: "Google Calendar API",
            url: "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com",
          },
        ],
      },
      {
        title: "Présente l'app",
        body: "Google Auth Platform › Premiers pas : nom « Orbit », ton adresse, audience « Externe ».",
        scene: {
          kind: "browser",
          url: "console.cloud.google.com/auth",
          crumbs: ["Google Auth Platform", "Présentation"],
          button: "Commencer",
        },
        links: [
          { label: "Google Auth Platform", url: "https://console.cloud.google.com/auth/overview" },
        ],
      },
      {
        title: "Ajoute les autorisations",
        body: "Accès aux données › Ajouter des champs d'application : colle ces deux adresses, une pour le mail, une pour l'agenda.",
        scene: {
          kind: "browser",
          url: "console.cloud.google.com/auth/scopes",
          crumbs: ["Accès aux données", "Champs d'application"],
          button: "Ajouter",
        },
        links: [
          { label: "Accès aux données", url: "https://console.cloud.google.com/auth/scopes" },
        ],
        copy: { label: "Copier les deux adresses", text: GOOGLE_SCOPES },
      },
      {
        title: "Publie l'app",
        body: "Audience › Publier l'application. En mode Test, Google coupe la connexion après 7 jours. Google affichera un avertissement « app non vérifiée » : c'est ton app, tu peux continuer.",
        scene: {
          kind: "browser",
          url: "console.cloud.google.com/auth/audience",
          crumbs: ["Audience", "État de publication"],
          button: "Publier",
        },
        links: [{ label: "Audience", url: "https://console.cloud.google.com/auth/audience" }],
      },
      {
        title: "Un client « Application de bureau »",
        body: "Clients › Créer un client, type « Application de bureau ». Google te donne un ID client et un code secret.",
        scene: {
          kind: "browser",
          url: "console.cloud.google.com/auth/clients",
          crumbs: ["Clients", "Application de bureau"],
          button: "Créer",
        },
        links: [
          { label: "Créer un client", url: "https://console.cloud.google.com/auth/clients/create" },
        ],
      },
      {
        title: "Colle-les dans Orbit",
        body: "Dans Google, ici : l'ID client et le code secret. Le secret va dans le trousseau du système, nulle part ailleurs.",
        scene: { kind: "key", label: "ID client + secret" },
      },
      {
        title: "Connecte ton compte",
        body: "« Se connecter avec Google », choisis ton compte, accepte. Une connexion donne le mail et l'agenda ; tu peux lier plusieurs comptes.",
        scene: {
          kind: "browser",
          url: "accounts.google.com",
          crumbs: ["Choisir un compte", "Orbit"],
          button: "Autoriser",
        },
      },
      {
        title: "C'est relié",
        body: "La première synchronisation démarre. g m ouvre le mail, g c l'agenda.",
        scene: { kind: "done", label: "Gmail et Agenda" },
      },
    ],
  },
  imap: {
    title: "Connecter un autre mail",
    minutes: 2,
    steps: [
      {
        title: "Un mot de passe d'application",
        body: "Gmail sans Google Cloud : active la validation en deux étapes, puis crée un mot de passe d'application (le mail seulement, pas l'agenda). Ailleurs (Infomaniak…), ton mot de passe habituel suffit souvent.",
        scene: {
          kind: "browser",
          url: "myaccount.google.com/apppasswords",
          crumbs: ["Sécurité", "Mots de passe des applications"],
          button: "Créer",
        },
        links: [
          {
            label: "Validation en deux étapes",
            url: "https://myaccount.google.com/signinoptions/twosv",
          },
          {
            label: "Mots de passe d'application",
            url: "https://myaccount.google.com/apppasswords",
          },
        ],
      },
      {
        title: "Colle-le dans Orbit",
        body: "Choisis ton fournisseur (les serveurs se remplissent seuls), entre ton adresse et le mot de passe. Il va dans le trousseau.",
        scene: { kind: "key", label: "Mot de passe" },
      },
      {
        title: "C'est relié",
        body: "Orbit vérifie la connexion puis rapatrie tes conversations. g m pour les voir.",
        scene: { kind: "done", label: "Mail" },
      },
    ],
  },
  github: {
    title: "Lier un compte GitHub de travail",
    minutes: 2,
    steps: [
      {
        title: "Un jeton préparé pour Orbit",
        body: "Ce compte sert au travail : issues, PR, revues, CI. Il est indépendant de ton compte Orbit, et tu peux en lier plusieurs. Le lien ouvre un jeton déjà réglé avec le droit « repo ».",
        scene: {
          kind: "browser",
          url: "github.com/settings/tokens/new",
          crumbs: ["Developer settings", "Personal access tokens"],
          button: "Generate token",
        },
        links: [
          {
            label: "Préparer le jeton",
            url: "https://github.com/settings/tokens/new?scopes=repo,read:user&description=Orbit",
          },
        ],
      },
      {
        title: "Génère-le et copie-le",
        body: "Choisis une expiration (courte, c'est plus sûr), génère, copie tout de suite : GitHub ne le montre qu'une fois.",
        scene: {
          kind: "browser",
          url: "github.com/settings/tokens",
          crumbs: ["Expiration", "Scopes : repo"],
          button: "Copy",
        },
      },
      {
        title: "Colle-le dans Orbit",
        body: "« + Compte GitHub », colle le jeton. Orbit vérifie à qui il appartient puis le range dans le trousseau.",
        scene: { kind: "key", label: "Jeton GitHub" },
      },
      {
        title: "Tes PR arrivent",
        body: "g f ouvre les Forges. Mentionne une PR dans un doc avec @ : son état reste à jour.",
        scene: { kind: "done", label: "GitHub" },
      },
    ],
  },
  gitlab: {
    title: "Lier un compte GitLab",
    minutes: 2,
    steps: [
      {
        title: "Un jeton d'accès",
        body: "Préférences › Jetons d'accès. « read_api » suffit pour lire, « api » pour commenter. Sur ton instance, même page sur ton domaine.",
        scene: {
          kind: "browser",
          url: "gitlab.com/-/user_settings/personal_access_tokens",
          crumbs: ["Préférences", "Jetons d'accès"],
          button: "Créer un jeton",
        },
        links: [
          {
            label: "Préparer le jeton",
            url: "https://gitlab.com/-/user_settings/personal_access_tokens?name=Orbit&scopes=read_api",
          },
        ],
      },
      {
        title: "Colle-le dans Orbit",
        body: "« + Compte GitLab », l'adresse de l'instance si ce n'est pas gitlab.com, puis le jeton. Il va dans le trousseau.",
        scene: { kind: "key", label: "Jeton GitLab" },
      },
      {
        title: "Tes merge requests arrivent",
        body: "g f ouvre les Forges, avec tes MR, issues et pipelines.",
        scene: { kind: "done", label: "GitLab" },
      },
    ],
  },
  git: {
    title: "Ajouter un dépôt Git",
    minutes: 1,
    steps: [
      {
        title: "Choisis un dossier",
        body: "g r ouvre Dépôts, puis « + » : n'importe quel dossier de ton dépôt. Orbit utilise ta configuration Git : clés SSH, signature, hooks.",
        scene: { kind: "folder", files: ["src/", ".git/", "README.md"] },
      },
      {
        title: "C'est prêt",
        body: "Espace indexe un fichier, Entrée ouvre le diff ligne à ligne, c écrit le commit.",
        scene: { kind: "done", label: "Dépôt" },
      },
    ],
  },
  ai: {
    title: "Ajouter un fournisseur IA",
    minutes: 2,
    steps: [
      {
        title: "Une clé API",
        body: "Crée une clé chez le fournisseur de ton choix. Ollama tourne sur ton ordinateur et n'en demande pas.",
        scene: {
          kind: "browser",
          url: "console.anthropic.com/settings/keys",
          crumbs: ["API keys"],
          button: "Create key",
        },
        links: [
          { label: "Anthropic", url: "https://console.anthropic.com/settings/keys" },
          { label: "OpenAI", url: "https://platform.openai.com/api-keys" },
          { label: "Ollama", url: "https://ollama.com/download" },
        ],
      },
      {
        title: "En local, avec Ollama",
        body: "Installe Ollama, télécharge un modèle : Orbit lui parle sur http://localhost:11434/v1, rien ne quitte ta machine.",
        scene: { kind: "terminal", command: "ollama pull llama3.1" },
        copy: { label: "Copier la commande", text: "ollama pull llama3.1" },
      },
      {
        title: "Colle-la dans Orbit",
        body: "Choisis le fournisseur, le modèle, colle la clé. Elle va dans le trousseau.",
        scene: { kind: "key", label: "Clé API" },
      },
      {
        title: "Mail et agenda : à toi de choisir",
        body: "Coché, l'agent peut lire ton mail ou ton agenda, et ce qu'il lit part chez ce fournisseur. Décoché, il n'a pas ces outils.",
        scene: { kind: "toggle", label: "Lecture de mes mails" },
      },
      {
        title: "Sur quoi on travaille ?",
        body: "Dans Home (rien de sélectionné) ou g a. Chaque action qui modifie ton espace t'est montrée avant : y pour accepter, n pour refuser.",
        scene: { kind: "done", label: "Agent" },
      },
    ],
  },
  mcp: {
    title: "Brancher Claude sur Orbit",
    minutes: 1,
    steps: [
      {
        title: "Une commande à coller",
        body: "Copie la commande affichée sur cette page et colle-la dans un terminal : Claude Code connaît alors Orbit. Pour Claude Desktop ou opencode, la même configuration est affichée.",
        scene: { kind: "terminal", command: "claude mcp add orbit -- orbit --mcp" },
      },
      {
        title: "Demande à Claude",
        body: "« Quelles tâches sont en retard ? » : Claude lit et écrit tes docs et tâches. Le mail ne passe jamais par MCP.",
        scene: { kind: "done", label: "Claude" },
      },
    ],
  },
  vaults: {
    title: "Ajouter un coffre de notes",
    minutes: 1,
    steps: [
      {
        title: "Choisis le dossier",
        body: "« Ajouter un coffre » : le dossier de ton coffre Obsidian, ou n'importe quel dossier de notes Markdown.",
        scene: { kind: "folder", files: ["Projets.md", "Idées.md", "Journal/"] },
      },
      {
        title: "Tes notes sont des blocks",
        body: "Cherchables, mentionnables avec @. Orbit écrit dans les fichiers eux-mêmes et garde tes liens [[wiki]].",
        scene: { kind: "done", label: "Coffre" },
      },
    ],
  },
  sync: {
    title: "Synchroniser tes appareils",
    minutes: 1,
    steps: [
      {
        title: "L'adresse de ton serveur",
        body: "Orbit Cloud tourne sur ton serveur. Une fois en ligne, colle son adresse https ici : la connexion utilise ton compte Orbit.",
        scene: { kind: "key", label: "https://sync…" },
      },
      {
        title: "Tes appareils convergent",
        body: "Docs, tâches et coffres se synchronisent ; deux modifications hors ligne sont fusionnées sans perte. Le mail et les conversations d'agent restent sur chaque appareil.",
        scene: { kind: "done", label: "Sync" },
      },
    ],
  },
};
