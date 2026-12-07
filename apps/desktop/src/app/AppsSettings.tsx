import ArrowLeft from "lucide-solid/icons/arrow-left";
import { createResource, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { AiSettings } from "./AiSettings";
import { AI_PRESETS, presetOf } from "./ai-presets";
import { dataVersion, ready } from "./blocks";
import { ClaudeSettings } from "./ClaudeSettings";
import { ForgeAccounts } from "./ForgeAccounts";
import { GuideLauncher } from "./Guide";
import { MailAccounts } from "./MailAccounts";
import { openedApp, setOpenedApp, setSettingsOpen } from "./state";
import { VaultList } from "./VaultList";

export interface AppEntry {
  id: string;
  name: string;
  tagline: string;
  /** Tile color and letter: no brand logos. */
  color: string;
  category: "Communication" | "Développement" | "IA" | "Notes et fichiers";
  /** Not built yet: shown greyed with « Bientôt ». */
  soon?: boolean;
  /** The connection guide, when it is shared with other apps. */
  guide?: string;
}

/**
 * Apps Orbit can link. The built-in ones come first; the marketplace will add to this list.
 */
export const APPS: AppEntry[] = [
  {
    id: "google",
    name: "Google",
    tagline: "Gmail et Google Agenda, une seule connexion",
    color: "#4285f4",
    category: "Communication",
  },
  {
    id: "imap",
    name: "Autre mail",
    tagline: "Tout serveur IMAP / SMTP (Infomaniak…)",
    color: "#6b7280",
    category: "Communication",
  },
  {
    id: "github",
    name: "GitHub",
    tagline: "Issues, pull requests, revues et CI",
    color: "#24292f",
    category: "Développement",
  },
  {
    id: "gitlab",
    name: "GitLab",
    tagline: "Issues, merge requests et pipelines",
    color: "#e24329",
    category: "Développement",
  },
  {
    id: "git",
    name: "Git",
    tagline: "Tes dépôts locaux : indexer, committer, pousser",
    color: "#f05032",
    category: "Développement",
  },
  ...AI_PRESETS.map(
    (preset): AppEntry => ({
      id: `ai-${preset.id}`,
      name: preset.id === "custom" ? "Autre fournisseur IA" : preset.label,
      tagline: preset.needsKey ? "Modèles par clé API" : "Modèles sur cet ordinateur, sans clé",
      color: preset.color,
      category: "IA",
      guide: "ai",
    }),
  ),
  {
    id: "pi",
    name: "pi",
    tagline: "L'agent de code pi branché sur Orbit",
    color: "#0f766e",
    category: "IA",
    soon: true,
  },
  {
    id: "mcp",
    name: "Claude et clients MCP",
    tagline: "Claude Code, Claude Desktop, opencode",
    color: "#8b5cf6",
    category: "IA",
  },
  {
    id: "vaults",
    name: "Coffres Markdown",
    tagline: "Obsidian et dossiers de notes",
    color: "#7c3aed",
    category: "Notes et fichiers",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    tagline: "Tes conversations dans Orbit",
    color: "#25d366",
    category: "Communication",
    soon: true,
  },
  {
    id: "slack",
    name: "Slack",
    tagline: "Canaux et messages directs",
    color: "#4a154b",
    category: "Communication",
    soon: true,
  },
  {
    id: "microsoft",
    name: "Outlook et Teams",
    tagline: "Mail, agenda et réunions Microsoft",
    color: "#0078d4",
    category: "Communication",
    soon: true,
  },
  {
    id: "telegram",
    name: "Telegram",
    tagline: "Conversations et canaux",
    color: "#229ed9",
    category: "Communication",
    soon: true,
  },
  {
    id: "linear",
    name: "Linear",
    tagline: "Issues et cycles",
    color: "#5e6ad2",
    category: "Développement",
    soon: true,
  },
  {
    id: "jira",
    name: "Jira",
    tagline: "Tickets et sprints",
    color: "#0052cc",
    category: "Développement",
    soon: true,
  },
  {
    id: "notion",
    name: "Notion",
    tagline: "Pages et bases de données",
    color: "#111111",
    category: "Notes et fichiers",
    soon: true,
  },
  {
    id: "drive",
    name: "Google Drive",
    tagline: "Fichiers comme blocks",
    color: "#0f9d58",
    category: "Notes et fichiers",
    soon: true,
  },
  {
    id: "figma",
    name: "Figma",
    tagline: "Fichiers et commentaires",
    color: "#a259ff",
    category: "Développement",
    soon: true,
  },
];

const CATEGORIES: AppEntry["category"][] = [
  "Communication",
  "Développement",
  "IA",
  "Notes et fichiers",
];

function Tile(props: { app: AppEntry; size?: number }): JSX.Element {
  const size = () => props.size ?? 32;
  return (
    <span
      aria-hidden="true"
      class="flex shrink-0 items-center justify-center rounded-lg font-semibold text-white"
      style={{
        background: props.app.color,
        width: `${size()}px`,
        height: `${size()}px`,
        "font-size": `${size() / 2.4}px`,
      }}
    >
      {props.app.name.charAt(0)}
    </span>
  );
}

function AppPanel(props: { id: string }): JSX.Element {
  if (props.id.startsWith("ai-")) return <AiSettings preset={props.id.slice(3)} />;
  switch (props.id) {
    case "google":
      return <MailAccounts part="google" />;
    case "imap":
      return <MailAccounts part="other" />;
    case "github":
      return <ForgeAccounts only="github" />;
    case "gitlab":
      return <ForgeAccounts only="gitlab" />;
    case "mcp":
      return <ClaudeSettings />;
    case "vaults":
      return <VaultList />;
    case "git":
      return (
        <p class="text-muted">
          Les dépôts s'ajoutent dans le module Dépôts (<kbd>g r</kbd>, bouton « + »). Git utilise ta
          configuration habituelle : clés SSH, signature, hooks.
        </p>
      );
    default:
      return null;
  }
}

/** Settings › Apps: what Orbit can link, built-in first, the rest marked « Bientôt ». */
export function AppsSettings(): JSX.Element {
  const [linked] = createResource(dataVersion, async () => {
    const [mail, forges, providers, vaults] = await Promise.all([
      commands.mailAccounts(),
      commands.forgeAccounts(),
      commands.aiProviders(),
      commands.listVaults(),
    ]);
    return {
      google: mail.filter((account) => account.google).length,
      imap: mail.filter((account) => !account.google).length,
      github: forges.filter((account) => account.kind === "github").length,
      gitlab: forges.filter((account) => account.kind === "gitlab").length,
      ...Object.fromEntries(
        AI_PRESETS.map((preset) => [
          `ai-${preset.id}`,
          providers.filter((entry) =>
            preset.id === "custom"
              ? presetOf(entry.config.base_url) === undefined
              : presetOf(entry.config.base_url)?.id === preset.id,
          ).length,
        ]),
      ),
      vaults: vaults.length,
    } as Record<string, number>;
  });
  const opened = () => APPS.find((app) => app.id === openedApp() && !app.soon);

  return (
    <Show
      when={opened()}
      fallback={
        <section aria-label="Apps" class="flex flex-col gap-5">
          <p class="text-muted">
            Les apps que tu lies à Orbit. Elles sont distinctes de ton compte Orbit : relier GitHub
            ici donne accès à tes issues et PR, pas à ton identité.
          </p>
          <For each={CATEGORIES}>
            {(category) => (
              <div class="flex flex-col gap-2">
                <h3 class="text-xs font-medium tracking-wide text-muted uppercase">{category}</h3>
                <div class="grid grid-cols-2 gap-2">
                  <For each={APPS.filter((app) => app.category === category)}>
                    {(app) => (
                      <button
                        type="button"
                        disabled={app.soon}
                        onClick={() => setOpenedApp(app.id)}
                        class="flex items-center gap-3 rounded-lg border border-border p-3 text-left enabled:hover:border-accent disabled:opacity-45"
                      >
                        <Tile app={app} />
                        <span class="flex min-w-0 flex-1 flex-col">
                          <span class="flex items-center gap-2 font-medium">
                            {app.name}
                            <Show when={app.soon}>
                              <span class="rounded-full bg-elev-2 px-1.5 text-[10px] font-normal text-muted">
                                Bientôt
                              </span>
                            </Show>
                            <Show when={(ready(linked)?.[app.id] ?? 0) > 0}>
                              <span class="rounded-full border border-accent px-1.5 text-[10px] font-normal text-accent">
                                {ready(linked)?.[app.id]} lié
                                {(ready(linked)?.[app.id] ?? 0) > 1 ? "s" : ""}
                              </span>
                            </Show>
                          </span>
                          <span class="truncate text-xs text-muted">{app.tagline}</span>
                        </span>
                      </button>
                    )}
                  </For>
                </div>
              </div>
            )}
          </For>
          <p class="text-xs text-muted">D'autres apps arriveront avec la marketplace.</p>
        </section>
      }
    >
      {(app) => (
        <section aria-label={app().name} class="flex flex-col gap-4">
          <button
            type="button"
            onClick={() => setOpenedApp(null)}
            class="inline-flex w-fit items-center gap-1.5 text-xs text-muted hover:text-text"
          >
            <ArrowLeft size={12} /> Apps
          </button>
          <div class="flex items-center gap-3">
            <Tile app={app()} size={40} />
            <div>
              <h3 class="font-medium">{app().name}</h3>
              <p class="text-xs text-muted">{app().tagline}</p>
            </div>
          </div>
          <GuideLauncher
            id={app().guide ?? app().id}
            firstTime={(ready(linked)?.[app().id] ?? 0) === 0}
          />
          <AppPanel id={app().id} />
        </section>
      )}
    </Show>
  );
}

/** Opens Settings › Apps, on one app if given. */
export function openApps(app: string | null = null): void {
  setOpenedApp(app);
  setSettingsOpen(true);
}
