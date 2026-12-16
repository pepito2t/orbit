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
  copies?: { field: string; value: string }[];
}

export interface Guide {
  title: string;
  minutes: number;
  steps: GuideStep[];
}

const GOOGLE_SCOPES =
  "https://mail.google.com/\nhttps://www.googleapis.com/auth/calendar\nhttps://www.googleapis.com/auth/drive";

const OUTLOOK_STEP: GuideStep = {
  title: "Outlook: one click",
  body: '"+ Outlook", sign in to Microsoft, accept: mail and calendar come together. For an outlook.com address, first turn on "Let devices and apps use IMAP" on outlook.com: Settings › Mail › Forwarding and IMAP. A work account may need its administrator\'s approval.',
  scene: {
    kind: "browser",
    url: "login.microsoftonline.com",
    crumbs: ["Choose an account", "Orbit"],
    button: "Accept",
  },
};

const ICLOUD_STEP: GuideStep = {
  title: "iCloud: an app-specific password",
  body: "On your Apple Account page, Sign-In and Security › App-Specific Passwords: create one named Orbit, then paste it with your address. It covers mail and calendars.",
  scene: {
    kind: "browser",
    url: "appleid.apple.com",
    crumbs: ["Sign-In and Security", "App-Specific Passwords"],
    button: "Create",
  },
  links: [{ label: "Apple Account", url: "https://appleid.apple.com/account/manage" }],
  copies: [{ field: "Password label", value: "Orbit" }],
};

/** One guide per thing the user can connect, keyed like the Apps catalog. */
export const GUIDES: Record<string, Guide> = {
  orbit: {
    title: "Create your Orbit account",
    minutes: 3,
    steps: [
      {
        title: "An OAuth App on GitHub",
        body: "One time only: Orbit identifies you with GitHub. Create an OAuth App named Orbit. Homepage and callback URL: http://localhost, they aren't used.",
        scene: {
          kind: "browser",
          url: "github.com/settings/applications/new",
          crumbs: ["OAuth Apps", "New OAuth App"],
          button: "Register application",
        },
        links: [{ label: "Open GitHub", url: "https://github.com/settings/applications/new" }],
        copies: [
          { field: "Application name", value: "Orbit" },
          { field: "Homepage URL", value: "http://localhost" },
          { field: "Authorization callback URL", value: "http://localhost" },
        ],
      },
      {
        title: "Turn on Device Flow",
        body: 'Tick "Enable Device Flow", then save. That\'s what lets you sign in with a simple code.',
        scene: { kind: "toggle", label: "Enable Device Flow" },
      },
      {
        title: "Paste the Client ID",
        body: "Copy the app's Client ID (no secret is needed) and paste it into Orbit.",
        scene: { kind: "key", label: "Client ID" },
      },
      {
        title: "Enter the code",
        body: '"Continue with GitHub" shows a code. Enter it at github.com/login/device, then authorize Orbit.',
        scene: { kind: "code", code: "WDJB-MJHT" },
        links: [{ label: "github.com/login/device", url: "https://github.com/login/device" }],
      },
      {
        title: "Welcome",
        body: "This account identifies you and syncs your devices. It only reads your profile and email; your repos are linked separately, in Settings › Apps.",
        scene: { kind: "done", label: "Orbit account" },
      },
    ],
  },
  google: {
    title: "Your own Google Cloud client",
    minutes: 6,
    steps: [
      {
        title: "Your Google Cloud project",
        body: "Orbit talks to Google through your own project: your data never goes through a third-party server. Create a project, the name doesn't matter.",
        scene: {
          kind: "browser",
          url: "console.cloud.google.com",
          crumbs: ["New project"],
          button: "Create",
        },
        links: [
          { label: "Create a project", url: "https://console.cloud.google.com/projectcreate" },
        ],
      },
      {
        title: "Enable Calendar and Drive",
        body: 'Open "Google Calendar API", then "Google Drive API", and click Enable on each. Mail doesn\'t need it: it goes through IMAP.',
        scene: {
          kind: "browser",
          url: "console.cloud.google.com/apis",
          crumbs: ["APIs & Services", "Google Calendar API"],
          button: "Enable",
        },
        links: [
          {
            label: "Google Calendar API",
            url: "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com",
          },
          {
            label: "Google Drive API",
            url: "https://console.cloud.google.com/apis/library/drive.googleapis.com",
          },
        ],
      },
      {
        title: "Describe the app",
        body: 'Google Auth Platform › Get started: name "Orbit", your email address, audience "External".',
        scene: {
          kind: "browser",
          url: "console.cloud.google.com/auth",
          crumbs: ["Google Auth Platform", "Overview"],
          button: "Get started",
        },
        links: [
          { label: "Google Auth Platform", url: "https://console.cloud.google.com/auth/overview" },
        ],
        copies: [{ field: "App name", value: "Orbit" }],
      },
      {
        title: "Add the permissions",
        body: "Data Access › Add or remove scopes: paste these addresses, for mail, calendar and Drive (files).",
        scene: {
          kind: "browser",
          url: "console.cloud.google.com/auth/scopes",
          crumbs: ["Data Access", "Scopes"],
          button: "Add or remove scopes",
        },
        links: [{ label: "Data Access", url: "https://console.cloud.google.com/auth/scopes" }],
        copies: [{ field: "Scopes", value: GOOGLE_SCOPES }],
      },
      {
        title: "Publish the app",
        body: 'Audience › Publish app. In Testing mode, Google cuts the connection after 7 days. Google will show an "unverified app" warning: it\'s your own app, you can continue.',
        scene: {
          kind: "browser",
          url: "console.cloud.google.com/auth/audience",
          crumbs: ["Audience", "Publishing status"],
          button: "Publish app",
        },
        links: [{ label: "Audience", url: "https://console.cloud.google.com/auth/audience" }],
      },
      {
        title: 'A "Desktop app" client',
        body: 'Clients › Create client, type "Desktop app". Google gives you a client ID and a client secret.',
        scene: {
          kind: "browser",
          url: "console.cloud.google.com/auth/clients",
          crumbs: ["Clients", "Desktop app"],
          button: "Create",
        },
        links: [
          { label: "Create a client", url: "https://console.cloud.google.com/auth/clients/create" },
        ],
      },
      {
        title: "Paste them into Orbit",
        body: "From Google, here: the client ID and the client secret. The secret goes in the system keychain, nowhere else.",
        scene: { kind: "key", label: "Client ID + secret" },
      },
      {
        title: "Connect your account",
        body: '"Sign in with Google", pick your account, accept. One connection covers mail and calendar; you can link several accounts.',
        scene: {
          kind: "browser",
          url: "accounts.google.com",
          crumbs: ["Choose an account", "Orbit"],
          button: "Allow",
        },
      },
      {
        title: "You're connected",
        body: "The first sync starts. Mail and the calendar open from the rail.",
        scene: { kind: "done", label: "Gmail and Calendar" },
      },
    ],
  },
  mail: {
    title: "Connect your mail",
    minutes: 1,
    steps: [
      {
        title: "Google: one click",
        body: '"Sign in with Google", pick your account, accept. The same sign-in also brings your Google Calendar.',
        scene: {
          kind: "browser",
          url: "accounts.google.com",
          crumbs: ["Choose an account", "Orbit"],
          button: "Allow",
        },
      },
      OUTLOOK_STEP,
      ICLOUD_STEP,
      {
        title: "Any other provider",
        body: "Your address and password: Orbit finds the servers by itself. If your provider requires it, use an app password.",
        scene: { kind: "key", label: "Password" },
      },
      {
        title: "You're connected",
        body: "Orbit checks the connection, then pulls in your conversations.",
        scene: { kind: "done", label: "Mail" },
      },
    ],
  },
  calendar: {
    title: "Connect your calendar",
    minutes: 1,
    steps: [
      {
        title: "Google: one click",
        body: '"Sign in with Google", pick your account, accept. The same sign-in also brings your Gmail.',
        scene: {
          kind: "browser",
          url: "accounts.google.com",
          crumbs: ["Choose an account", "Orbit"],
          button: "Allow",
        },
      },
      OUTLOOK_STEP,
      ICLOUD_STEP,
      {
        title: "Any CalDAV server",
        body: "Your address and password: Orbit finds the server of Fastmail, Yahoo, Infomaniak, mailbox.org and Posteo. For any other (Nextcloud…), its address goes under Advanced. Orbit finds the calendars.",
        scene: { kind: "key", label: "https://caldav…" },
      },
      {
        title: "You're connected",
        body: "Your calendars appear in a few seconds.",
        scene: { kind: "done", label: "Calendar" },
      },
    ],
  },
  telegram: {
    title: "Connect Telegram",
    minutes: 1,
    steps: [
      {
        title: "Your phone number",
        body: "The number of your Telegram account, in international format. Telegram sends a code to your Telegram apps.",
        scene: { kind: "key", label: "+33 6 12 34 56 78" },
      },
      {
        title: "The code, then your password",
        body: "Type the code from Telegram. If your account has two-step verification, Orbit then asks for its password.",
        scene: { kind: "code", code: "12345" },
      },
      {
        title: "Your chats are here",
        body: "Telegram joins Messages in the rail: read a chat, answer it, and get a notification for each new message.",
        scene: { kind: "done", label: "Telegram" },
      },
    ],
  },
  whatsapp: {
    title: "Link WhatsApp",
    minutes: 1,
    steps: [
      {
        title: "Link a device",
        body: "On your phone, open WhatsApp › Settings › Linked devices › Link a device and scan the QR code Orbit shows, or link with your phone number and type the code Orbit gives.",
        scene: { kind: "code", code: "ABCD-EFGH" },
      },
      {
        title: "Your chats are here",
        body: "WhatsApp joins Messages in the rail: read a chat, answer it, and get a notification for each new message.",
        scene: { kind: "done", label: "WhatsApp" },
      },
    ],
  },
  trello: {
    title: "Connect Trello",
    minutes: 1,
    steps: [
      {
        title: "Allow Orbit in Trello",
        body: '"Connect Trello" opens Trello in your browser: check the account and click Allow. If the page shows a token instead of coming back, copy it and use "Paste a token instead".',
        scene: {
          kind: "browser",
          url: "trello.com",
          crumbs: ["Let Orbit use your account?"],
          button: "Allow",
        },
      },
      {
        title: "Your boards are here",
        body: "In Tasks › Kanban, the board picker next to List / Kanban lists your Trello boards by workspace.",
        scene: { kind: "done", label: "Trello" },
      },
    ],
  },
  drive: {
    title: "Use your Google Drive",
    minutes: 1,
    steps: [
      {
        title: "Turn Drive on",
        body: '"Turn on Drive" next to your Google account. Google asks again for what Orbit already uses, plus Drive: browse, search, preview and upload. Each account has its own switch.',
        scene: {
          kind: "browser",
          url: "accounts.google.com",
          crumbs: ["Choose an account", "Orbit"],
          button: "Allow",
        },
      },
      {
        title: "Your files are here",
        body: "Drive shows recent and starred files, search and previews. The search bar finds Drive files too, and @ hands one to the agent.",
        scene: { kind: "done", label: "Drive" },
      },
    ],
  },
  github: {
    title: "Link a work GitHub account",
    minutes: 2,
    steps: [
      {
        title: "A token prepared for Orbit",
        body: 'This account is for work: issues, PRs, reviews, CI. It\'s independent of your Orbit account, and you can link several. The link opens a token already set up with the "repo" scope.',
        scene: {
          kind: "browser",
          url: "github.com/settings/tokens/new",
          crumbs: ["Developer settings", "Personal access tokens"],
          button: "Generate token",
        },
        links: [
          {
            label: "Prepare the token",
            url: "https://github.com/settings/tokens/new?scopes=repo,read:user&description=Orbit",
          },
        ],
        copies: [
          { field: "Note", value: "Orbit" },
          { field: "Select scopes", value: "repo, read:user" },
        ],
      },
      {
        title: "Generate it and copy it",
        body: "Pick an expiration (short is safer), generate, and copy it right away: GitHub only shows it once.",
        scene: {
          kind: "browser",
          url: "github.com/settings/tokens",
          crumbs: ["Expiration", "Scopes: repo"],
          button: "Copy",
        },
      },
      {
        title: "Paste it into Orbit",
        body: '"+ GitHub account", paste the token. Orbit checks who it belongs to, then stores it in the keychain.',
        scene: { kind: "key", label: "GitHub token" },
      },
      {
        title: "Your PRs show up",
        body: "Mention a PR in a doc with @: its status stays up to date.",
        scene: { kind: "done", label: "GitHub" },
      },
    ],
  },
  gitlab: {
    title: "Link a GitLab account",
    minutes: 2,
    steps: [
      {
        title: "An access token",
        body: 'Preferences › Access tokens. "read_api" is enough to read, "api" to comment. On your own instance, it\'s the same page on your domain.',
        scene: {
          kind: "browser",
          url: "gitlab.com/-/user_settings/personal_access_tokens",
          crumbs: ["Preferences", "Access tokens"],
          button: "Add new token",
        },
        links: [
          {
            label: "Prepare the token",
            url: "https://gitlab.com/-/user_settings/personal_access_tokens?name=Orbit&scopes=read_api",
          },
        ],
        copies: [
          { field: "Token name", value: "Orbit" },
          { field: "Scopes", value: "read_api" },
        ],
      },
      {
        title: "Paste it into Orbit",
        body: '"+ GitLab account", the instance address if it isn\'t gitlab.com, then the token. It goes in the keychain.',
        scene: { kind: "key", label: "GitLab token" },
      },
      {
        title: "Your merge requests show up",
        body: "Forges shows your MRs, issues and pipelines.",
        scene: { kind: "done", label: "GitLab" },
      },
    ],
  },
  git: {
    title: "Add a Git repo",
    minutes: 1,
    steps: [
      {
        title: "Pick a folder",
        body: 'In Forges, click "+" and pick any folder inside your repo. Orbit uses your Git configuration: SSH keys, signing, hooks.',
        scene: { kind: "folder", files: ["src/", ".git/", "README.md"] },
      },
      {
        title: "You're set",
        body: "Space stages a file, Enter opens the line-by-line diff, c writes the commit.",
        scene: { kind: "done", label: "Repo" },
      },
    ],
  },
  ai: {
    title: "Add an AI provider",
    minutes: 2,
    steps: [
      {
        title: "An API key",
        body: "Create a key with the provider of your choice. Ollama runs on your computer and doesn't need one.",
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
        title: "Locally, with Ollama",
        body: "Install Ollama and download a model: Orbit talks to it at http://localhost:11434/v1, nothing leaves your machine.",
        scene: { kind: "terminal", command: "ollama pull llama3.1" },
        copies: [
          { field: "Command", value: "ollama pull llama3.1" },
          { field: "Base URL", value: "http://localhost:11434/v1" },
        ],
      },
      {
        title: "Paste it into Orbit",
        body: "Pick the provider, the model, paste the key. It goes in the keychain.",
        scene: { kind: "key", label: "API key" },
      },
      {
        title: "Mail and calendar: your choice",
        body: "When ticked, the agent can read your mail or calendar, and what it reads goes to that provider. When unticked, it doesn't have those tools.",
        scene: { kind: "toggle", label: "Read my mail" },
      },
      {
        title: "What are we working on?",
        body: "In Home (with nothing selected). Every action that changes your workspace is shown to you first: accept or decline it.",
        scene: { kind: "done", label: "Agent" },
      },
    ],
  },
  mcp: {
    title: "Plug Claude into Orbit",
    minutes: 1,
    steps: [
      {
        title: "A command to paste",
        body: "Copy the command shown on this page and paste it into a terminal: Claude Code then knows Orbit. For Claude Desktop or opencode, the same configuration is shown.",
        scene: { kind: "terminal", command: "claude mcp add orbit -- orbit --mcp" },
        copies: [{ field: "Command", value: "claude mcp add orbit -- orbit --mcp" }],
      },
      {
        title: "Ask Claude",
        body: '"Which tasks are overdue?": Claude reads and writes your docs and tasks. Mail never goes through MCP.',
        scene: { kind: "done", label: "Claude" },
      },
    ],
  },
  vaults: {
    title: "Add a notes vault",
    minutes: 1,
    steps: [
      {
        title: "Pick the folder",
        body: '"Add a vault": your Obsidian vault folder, or any folder of Markdown notes.',
        scene: { kind: "folder", files: ["Projects.md", "Ideas.md", "Journal/"] },
      },
      {
        title: "Your notes are blocks",
        body: "Searchable, mentionable with @. Orbit writes to the files themselves and keeps your [[wiki]] links.",
        scene: { kind: "done", label: "Vault" },
      },
    ],
  },
  sync: {
    title: "Sync your devices",
    minutes: 1,
    steps: [
      {
        title: "Your server's address",
        body: "Orbit Cloud runs on your server. Once it's online, paste its https address here: the connection uses your Orbit account.",
        scene: { kind: "key", label: "https://sync…" },
      },
      {
        title: "Your devices converge",
        body: "Docs, tasks and vaults sync; two offline edits are merged without loss. Mail and agent conversations stay on each device.",
        scene: { kind: "done", label: "Sync" },
      },
    ],
  },
};
