import ArrowLeft from "lucide-solid/icons/arrow-left";
import Calendar from "lucide-solid/icons/calendar";
import Globe from "lucide-solid/icons/globe";
import Hash from "lucide-solid/icons/hash";
import Mail from "lucide-solid/icons/mail";
import {
  type SimpleIcon,
  siFigma,
  siGit,
  siGithub,
  siGitlab,
  siGoogledrive,
  siJira,
  siLinear,
  siMarkdown,
  siModelcontextprotocol,
  siNotion,
  siPi,
  siTelegram,
  siWhatsapp,
} from "simple-icons";
import { type Component, createResource, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { BrandIcon } from "../ui/BrandIcon";
import { AiSettings } from "./AiSettings";
import { AI_PRESETS, lookOf } from "./ai-presets";
import { dataVersion, ready } from "./blocks";
import { CalendarAccounts } from "./CalendarAccounts";
import { ClaudeSettings } from "./ClaudeSettings";
import { DriveAccounts } from "./DriveAccounts";
import { ForgeAccounts } from "./ForgeAccounts";
import { GuideLauncher } from "./Guide";
import { MailAccounts } from "./MailAccounts";
import { openedApp, setOpenedApp, setSettingsOpen } from "./state";
import { TelegramSettings } from "./TelegramSettings";
import { VaultList } from "./VaultList";
import { WebAppsSettings } from "./WebAppsSettings";

export interface AppEntry {
  id: string;
  name: string;
  tagline: string;
  /** Letter tile colour, used when the brand has no icon. */
  color: string;
  icon?: SimpleIcon;
  /** A generic symbol, for what is no single brand (Mail, Calendar…). */
  glyph?: Component<{ size?: number }>;
  category: "Communication" | "Development" | "AI" | "Notes and files";
  /** Not built yet: shown greyed with "Soon". */
  soon?: boolean;
  /** The connection guide, when it is shared with other apps. */
  guide?: string;
}

/**
 * Apps Orbit can link. The built-in ones come first; the marketplace will add to this list.
 */
export const APPS: AppEntry[] = [
  {
    id: "mail",
    name: "Mail",
    tagline: "Gmail, iCloud or any IMAP server",
    color: "#2563eb",
    glyph: Mail,
    category: "Communication",
  },
  {
    id: "calendar",
    name: "Calendar",
    tagline: "Google, iCloud or any CalDAV server",
    color: "#e8710a",
    glyph: Calendar,
    category: "Communication",
  },
  {
    id: "web-apps",
    name: "Web apps",
    tagline: "Slack, Discord or any site, in the rail",
    color: "var(--accent)",
    glyph: Globe,
    category: "Communication",
  },
  {
    id: "github",
    name: "GitHub",
    tagline: "Issues, pull requests, reviews and CI",
    color: "#24292f",
    icon: siGithub,
    category: "Development",
  },
  {
    id: "gitlab",
    name: "GitLab",
    tagline: "Issues, merge requests and pipelines",
    color: "#e24329",
    icon: siGitlab,
    category: "Development",
  },
  {
    id: "git",
    name: "Git",
    tagline: "Your local repos: stage, commit, push",
    color: "#f05032",
    icon: siGit,
    category: "Development",
  },
  ...AI_PRESETS.map(
    (preset): AppEntry => ({
      id: `ai-${preset.id}`,
      name: preset.id === "custom" ? "Other AI provider" : preset.label,
      tagline: preset.needsKey ? "Models via API key" : "Models on this computer, no key",
      color: preset.color,
      icon: preset.icon,
      glyph: preset.glyph,
      category: "AI",
      guide: "ai",
    }),
  ),
  {
    id: "pi",
    name: "pi",
    tagline: "The pi coding agent, plugged into Orbit",
    color: "#0f766e",
    icon: siPi,
    category: "AI",
    soon: true,
  },
  {
    id: "mcp",
    name: "Claude and MCP clients",
    tagline: "Claude Code, Claude Desktop, opencode",
    color: "#8b5cf6",
    icon: siModelcontextprotocol,
    category: "AI",
  },
  {
    id: "vaults",
    name: "Markdown vaults",
    tagline: "Obsidian and note folders",
    color: "#7c3aed",
    icon: siMarkdown,
    category: "Notes and files",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    tagline: "Your chats in Orbit",
    color: "#25d366",
    icon: siWhatsapp,
    category: "Communication",
    soon: true,
  },
  {
    id: "slack",
    name: "Slack",
    tagline: "Channels and direct messages",
    color: "#4a154b",
    glyph: Hash,
    category: "Communication",
    soon: true,
  },
  {
    id: "telegram",
    name: "Telegram",
    tagline: "Chats and channels",
    color: "#229ed9",
    icon: siTelegram,
    category: "Communication",
  },
  {
    id: "linear",
    name: "Linear",
    tagline: "Issues and cycles",
    color: "#5e6ad2",
    icon: siLinear,
    category: "Development",
    soon: true,
  },
  {
    id: "jira",
    name: "Jira",
    tagline: "Tickets and sprints",
    color: "#0052cc",
    icon: siJira,
    category: "Development",
    soon: true,
  },
  {
    id: "notion",
    name: "Notion",
    tagline: "Pages and databases",
    color: "#111111",
    icon: siNotion,
    category: "Notes and files",
    soon: true,
  },
  {
    id: "drive",
    name: "Google Drive",
    tagline: "Recent files, search and previews",
    color: "#0f9d58",
    icon: siGoogledrive,
    category: "Notes and files",
  },
  {
    id: "figma",
    name: "Figma",
    tagline: "Files and comments",
    color: "#a259ff",
    icon: siFigma,
    category: "Development",
    soon: true,
  },
];

const FORGE_APPS = ["github", "gitlab"];

const CATEGORIES: AppEntry["category"][] = [
  "Communication",
  "Development",
  "AI",
  "Notes and files",
];

function Tile(props: { app: AppEntry; size?: number }): JSX.Element {
  return (
    <BrandIcon
      icon={props.app.icon}
      glyph={props.app.glyph}
      name={props.app.name}
      color={props.app.color}
      size={props.size}
    />
  );
}

function AppPanel(props: { id: string }): JSX.Element {
  if (props.id.startsWith("ai-")) return <AiSettings preset={props.id.slice(3)} />;
  switch (props.id) {
    case "mail":
      return <MailAccounts />;
    case "calendar":
      return <CalendarAccounts />;
    case "drive":
      return <DriveAccounts />;
    case "github":
      return <ForgeAccounts only="github" />;
    case "gitlab":
      return <ForgeAccounts only="gitlab" />;
    case "mcp":
      return <ClaudeSettings />;
    case "vaults":
      return <VaultList />;
    case "web-apps":
      return <WebAppsSettings />;
    case "telegram":
      return <TelegramSettings />;
    case "git":
      return (
        <p class="text-muted">
          {t(
            'Add repos in Forges ({keys}, "+" button). Git uses your usual configuration: SSH keys, signing, hooks.',
            { keys: "g r" },
          )}
        </p>
      );
    default:
      return null;
  }
}

/** Settings › Apps: what Orbit can link, built-in first, the rest marked "Soon". */
export function AppsSettings(): JSX.Element {
  const [linked] = createResource(dataVersion, async () => {
    const [mail, calendars, drives, forges, providers, vaults, webApps, telegram] =
      await Promise.all([
        commands.mailAccounts(),
        commands.calendarAccounts(),
        commands.driveAccounts(),
        commands.forgeAccounts(),
        commands.aiProviders(),
        commands.listVaults(),
        commands.webApps(),
        commands.telegramStatus(),
      ]);
    return {
      mail: mail.length,
      calendar: calendars.filter((account) => account.enabled).length,
      drive: drives.filter((account) => account.enabled).length,
      github: forges.filter((account) => account.kind === "github").length,
      gitlab: forges.filter((account) => account.kind === "gitlab").length,
      ...Object.fromEntries(
        AI_PRESETS.map((preset) => [
          `ai-${preset.id}`,
          providers.filter((entry) =>
            preset.id === "custom"
              ? lookOf(entry.config) === undefined
              : lookOf(entry.config)?.id === preset.id,
          ).length,
        ]),
      ),
      vaults: vaults.length,
      "web-apps": webApps.length,
      telegram: telegram.signed_in ? 1 : 0,
    } as Record<string, number>;
  });
  const opened = () => APPS.find((app) => app.id === openedApp() && !app.soon);

  return (
    <Show
      when={opened()}
      fallback={
        <section aria-label={t("Apps")} class="flex flex-col gap-5">
          <p class="text-muted">
            {t(
              "The apps you link to Orbit. They are separate from your Orbit account: linking GitHub here gives access to your issues and PRs, not your identity.",
            )}
          </p>
          <For each={CATEGORIES}>
            {(category) => (
              <div class="flex flex-col gap-2">
                <h3 class="text-xs font-medium tracking-wide text-muted uppercase">
                  {t(category)}
                </h3>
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
                            {t(app.name)}
                            <Show when={app.soon}>
                              <span class="rounded-full bg-elev-2 px-1.5 text-[0.625rem] font-normal text-muted">
                                {t("Soon")}
                              </span>
                            </Show>
                            <Show when={(ready(linked)?.[app.id] ?? 0) > 0}>
                              <span class="rounded-full border border-accent px-1.5 text-[0.625rem] font-normal text-accent">
                                {t("{count} linked", { count: ready(linked)?.[app.id] ?? 0 })}
                              </span>
                            </Show>
                          </span>
                          <span class="truncate text-xs text-muted">{t(app.tagline)}</span>
                        </span>
                      </button>
                    )}
                  </For>
                </div>
              </div>
            )}
          </For>
          <p class="text-xs text-muted">{t("More apps are coming with the marketplace.")}</p>
        </section>
      }
    >
      {(app) => (
        <section aria-label={t(app().name)} class="flex flex-col gap-4">
          <button
            type="button"
            onClick={() => setOpenedApp(null)}
            class="inline-flex w-fit items-center gap-1.5 text-xs text-muted hover:text-text"
          >
            <ArrowLeft size={12} /> {t("Apps")}
          </button>
          <div class="flex items-center gap-3">
            <Tile app={app()} size={40} />
            <div>
              <h3 class="font-medium">{t(app().name)}</h3>
              <p class="text-xs text-muted">{t(app().tagline)}</p>
            </div>
          </div>
          <AppPanel id={app().id} />
          {/* Forge and AI panels keep their guide inside "Advanced", beside the manual path. */}
          <Show when={!FORGE_APPS.includes(app().id) && !app().id.startsWith("ai-")}>
            <GuideLauncher id={app().guide ?? app().id} />
          </Show>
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
