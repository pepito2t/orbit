import Calendar from "lucide-solid/icons/calendar";
import Mail from "lucide-solid/icons/mail";
import {
  type SimpleIcon,
  siGit,
  siGithub,
  siGitlab,
  siGoogledrive,
  siMarkdown,
  siModelcontextprotocol,
  siTelegram,
  siWhatsapp,
} from "simple-icons";
import { type Component, createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { BrandIcon } from "../ui/BrandIcon";
import { Chip } from "../ui/Chip";
import { EmptyState } from "../ui/Feedback";
import { card, field, listRow, NO_TEXT_ASSIST } from "../ui/inputs";
import { SectionHeader } from "../ui/SectionHeader";
import { AiSettings } from "./AiSettings";
import { AI_PRESETS, lookOf } from "./ai-presets";
import { dataVersion, ready } from "./blocks";
import { CalendarAccounts } from "./CalendarAccounts";
import { ClaudeSettings } from "./ClaudeSettings";
import { DriveAccounts } from "./DriveAccounts";
import { ForgeAccounts } from "./ForgeAccounts";
import { GuideLauncher } from "./Guide";
import { MailAccounts } from "./MailAccounts";
import { NotesTree } from "./NotesTree";
import { openedApp, setOpenedApp, setSettingsOpen } from "./state";
import { TelegramSettings } from "./TelegramSettings";
import { WhatsAppSettings } from "./WhatsAppSettings";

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
    id: "drive",
    name: "Google Drive",
    tagline: "Recent files, search and previews",
    color: "#0f9d58",
    icon: siGoogledrive,
    category: "Notes and files",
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
      return (
        <NotesTree
          fallback={
            <p class="px-2 text-xs text-muted">
              {t("Add an Obsidian folder to edit your notes here.")}
            </p>
          }
        />
      );
    case "telegram":
      return <TelegramSettings />;
    case "whatsapp":
      return <WhatsAppSettings />;
    case "git":
      return (
        <p class="text-muted">
          {t(
            'Add repos in Forges ("+" button). Git uses your usual configuration: SSH keys, signing, hooks.',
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
    const [mail, calendars, drives, forges, providers, vaults, telegram, whatsapp] =
      await Promise.all([
        commands.mailAccounts(),
        commands.calendarAccounts(),
        commands.driveAccounts(),
        commands.forgeAccounts(),
        commands.aiProviders(),
        commands.listVaults(),
        commands.telegramStatus(),
        commands.whatsappStatus(),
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
      telegram: telegram.signed_in ? 1 : 0,
      whatsapp: whatsapp.signed_in ? 1 : 0,
    } as Record<string, number>;
  });
  const [query, setQuery] = createSignal("");
  const opened = () => APPS.find((app) => app.id === openedApp() && !app.soon);
  const linkedCount = (id: string) => ready(linked)?.[id] ?? 0;
  const matching = (category: AppEntry["category"]) => {
    const needle = query().trim().toLowerCase();
    return APPS.filter(
      (app) => app.category === category && (!needle || t(app.name).toLowerCase().includes(needle)),
    );
  };

  return (
    <div class="grid h-full min-h-0 grid-cols-[minmax(15rem,21rem)_1fr] gap-5">
      <div class="flex min-h-0 flex-col gap-3">
        <input
          {...NO_TEXT_ASSIST}
          type="search"
          aria-label={t("Search services")}
          placeholder={t("Search services")}
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          class={`${field} w-full shrink-0`}
        />
        <nav
          aria-label={t("Apps")}
          class={`${card} flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-1.5`}
        >
          <For each={CATEGORIES.filter((category) => matching(category).length > 0)}>
            {(category) => (
              <div class="flex flex-col gap-0.5">
                <SectionHeader plain as="div" title={t(category)} class="px-2 pt-1.5 pb-1" />
                <For each={matching(category)}>
                  {(app) => (
                    <button
                      type="button"
                      disabled={app.soon}
                      data-selected={opened()?.id === app.id ? "" : undefined}
                      onClick={() => setOpenedApp(app.id)}
                      class={`${listRow} h-12 px-2 text-text disabled:opacity-45`}
                    >
                      <Tile app={app} size={30} />
                      <span class="flex min-w-0 flex-1 flex-col">
                        <span class="flex items-center gap-2 truncate font-medium">
                          {t(app.name)}
                          <Show when={app.soon}>
                            <Chip>{t("Soon")}</Chip>
                          </Show>
                        </span>
                        <span class="truncate text-meta text-muted">{t(app.tagline)}</span>
                      </span>
                      <Show
                        when={linkedCount(app.id) > 0}
                        fallback={
                          <Show when={!app.soon}>
                            <span class="shrink-0 text-meta text-accent">{t("Connect")}</span>
                          </Show>
                        }
                      >
                        <span
                          title={t("{count} linked", { count: linkedCount(app.id) })}
                          class="flex shrink-0 items-center gap-1.5 font-mono text-mono text-muted"
                        >
                          {linkedCount(app.id)}
                          <span aria-hidden="true" class="size-1.5 rounded-full bg-success" />
                          <span class="sr-only">
                            {t("{count} linked", { count: linkedCount(app.id) })}
                          </span>
                        </span>
                      </Show>
                    </button>
                  )}
                </For>
              </div>
            )}
          </For>
          <p class="px-2 py-1.5 text-meta text-muted">
            {t("More apps are coming with the marketplace.")}
          </p>
        </nav>
      </div>
      <Show
        when={opened()}
        fallback={
          <div class={`${card} min-h-0`}>
            <EmptyState
              title={t("Pick an app")}
              message={t(
                "The apps you link to Orbit. They are separate from your Orbit account: linking GitHub here gives access to your issues and PRs, not your identity.",
              )}
            />
          </div>
        }
      >
        {(app) => (
          <section
            aria-label={t(app().name)}
            class={`${card} flex min-h-0 flex-col gap-4 overflow-y-auto p-5`}
          >
            <div class="flex items-center gap-3">
              <Tile app={app()} size={36} />
              <div class="min-w-0 flex-1">
                <h3 class="truncate text-body font-semibold">{t(app().name)}</h3>
                <p class="truncate text-meta text-muted">{t(app().tagline)}</p>
              </div>
              <Show when={linkedCount(app().id) > 0}>
                <Chip dot="accent">{t("{count} linked", { count: linkedCount(app().id) })}</Chip>
              </Show>
            </div>
            <AppPanel id={app().id} />
            {/* Forge and AI panels keep their guide inside "Advanced", beside the manual path. */}
            <Show when={!FORGE_APPS.includes(app().id) && !app().id.startsWith("ai-")}>
              <GuideLauncher id={app().guide ?? app().id} />
            </Show>
          </section>
        )}
      </Show>
    </div>
  );
}

/** Opens Settings › Apps, on one app if given. */
export function openApps(app: string | null = null): void {
  setOpenedApp(app);
  setSettingsOpen(true);
}
