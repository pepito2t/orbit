import Calendar from "lucide-solid/icons/calendar";
import Folder from "lucide-solid/icons/folder";
import GitBranch from "lucide-solid/icons/git-branch";
import GitMerge from "lucide-solid/icons/git-merge";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import HardDrive from "lucide-solid/icons/hard-drive";
import Mail from "lucide-solid/icons/mail";
import MessageCircle from "lucide-solid/icons/message-circle";
import Plug from "lucide-solid/icons/plug";
import Search from "lucide-solid/icons/search";
import Send from "lucide-solid/icons/send";
import Sparkles from "lucide-solid/icons/sparkles";
import SquareKanban from "lucide-solid/icons/square-kanban";
import { type Component, createResource, createSignal, For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { t } from "../i18n";
import { IS_MAC } from "../keymap/keymap";
import { Chip } from "../ui/Chip";
import { EmptyState } from "../ui/Feedback";
import { card, field, listRow, NO_TEXT_ASSIST } from "../ui/inputs";
import { TINT_TEXT, type Tint } from "../ui/OrbitRing";
import { AiSettings } from "./AiSettings";
import { dataVersion, ready } from "./blocks";
import { CalendarAccounts } from "./CalendarAccounts";
import { ClaudeSettings } from "./ClaudeSettings";
import { DriveAccounts } from "./DriveAccounts";
import { ForgeAccounts } from "./ForgeAccounts";
import { GuideLauncher } from "./Guide";
import { linkedCounts } from "./linked-apps";
import { MailAccounts } from "./MailAccounts";
import { openedApp, setOpenedApp, setSettingsOpen } from "./state";
import { TelegramSettings } from "./TelegramSettings";
import { TrelloSettings } from "./TrelloSettings";
import { VaultSettings } from "./VaultSettings";
import { WhatsAppSettings } from "./WhatsAppSettings";

export interface AppEntry {
  id: string;
  name: string;
  tagline: string;
  /** A neutral line icon, tinted by the kind of thing the app brings. */
  icon: Component<{ size?: number; strokeWidth?: number }>;
  tint: Tint;
  /** How it signs in, shown in mono under the name: "OAuth · GitHub", "Phone + code". */
  method: string;
  /** What a linked item is called: accounts, or folders for vaults. */
  unit?: "folders";
  /** Not built yet: shown greyed with "Soon". */
  soon?: boolean;
}

/**
 * Apps Orbit can link. The built-in ones come first; the marketplace will add to this list.
 */
export const APPS: AppEntry[] = [
  {
    id: "mail",
    name: "Mail",
    tagline: "Gmail, Outlook, iCloud or any IMAP server",
    icon: Mail,
    tint: "mail",
    method: "OAuth · IMAP",
  },
  {
    id: "calendar",
    name: "Calendar",
    tagline: "Google, Outlook, iCloud or any CalDAV server",
    icon: Calendar,
    tint: "mail",
    method: "OAuth · CalDAV",
  },
  {
    id: "github",
    name: "GitHub",
    tagline: "Issues, pull requests, reviews and CI",
    icon: GitPullRequest,
    tint: "forge",
    method: "OAuth · GitHub",
  },
  {
    id: "gitlab",
    name: "GitLab",
    tagline: "Issues, merge requests and pipelines",
    icon: GitMerge,
    tint: "forge",
    method: "OAuth · GitLab",
  },
  {
    id: "git",
    name: "Git",
    tagline: "Your local repos: stage, commit, push",
    icon: GitBranch,
    tint: "task",
    method: "SSH key",
  },
  {
    id: "ai",
    name: "AI providers",
    tagline: "Claude, ChatGPT, Gemini or models on this computer",
    icon: Sparkles,
    tint: "agent",
    method: "API key",
  },
  {
    id: "mcp",
    name: "Claude and MCP clients",
    tagline: "Claude Code, Claude Desktop, opencode",
    icon: Plug,
    tint: "agent",
    method: "Local server",
  },
  {
    id: "vaults",
    name: "Markdown vaults",
    tagline: "Obsidian and note folders",
    icon: Folder,
    tint: "doc",
    method: "Local folder",
    unit: "folders",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    tagline: "Your chats in Orbit",
    icon: MessageCircle,
    tint: "person",
    method: "QR code · phone",
  },
  {
    id: "telegram",
    name: "Telegram",
    tagline: "Chats and channels",
    icon: Send,
    tint: "mail",
    method: "Phone + code",
  },
  {
    id: "drive",
    name: "Google Drive",
    tagline: "Recent files, search and previews",
    icon: HardDrive,
    tint: "file",
    method: "OAuth · Google",
  },
  {
    id: "trello",
    name: "Trello",
    tagline: "Your boards on the Tasks kanban",
    icon: SquareKanban,
    tint: "task",
    method: "OAuth · Trello",
  },
];

const FORGE_APPS = ["github", "gitlab"];

const GUIDE_INSIDE = ["telegram", "vaults"];

const SIGN_IN_APPS = ["github", "gitlab", "telegram", "whatsapp"];

/** "3 accounts", "1 folder": what is linked, counted in the app's own unit. */
const linkedLabel = (app: AppEntry, count: number): string =>
  app.unit === "folders"
    ? count === 1
      ? t("{count} folder", { count })
      : t("{count} folders", { count })
    : count === 1
      ? t("{count} account", { count })
      : t("{count} accounts", { count });

const callToAction = (app: AppEntry): string =>
  SIGN_IN_APPS.includes(app.id) ? t("Sign in") : t("Connect");

function Tile(props: { app: AppEntry; size?: number }): JSX.Element {
  const size = () => props.size ?? 32;
  return (
    <span
      aria-hidden="true"
      class={`flex shrink-0 items-center justify-center rounded-tile border border-border bg-elev-2 ${TINT_TEXT[props.app.tint]}`}
      style={{ width: `${size()}px`, height: `${size()}px` }}
    >
      <Dynamic component={props.app.icon} size={Math.round(size() * 0.5)} strokeWidth={1.75} />
    </span>
  );
}

function AppPanel(props: { id: string }): JSX.Element {
  switch (props.id) {
    case "ai":
      return <AiSettings />;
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
      return <VaultSettings />;
    case "telegram":
      return <TelegramSettings />;
    case "whatsapp":
      return <WhatsAppSettings />;
    case "trello":
      return <TrelloSettings />;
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
  const [linked] = createResource(dataVersion, linkedCounts);
  const [query, setQuery] = createSignal("");
  const opened = () => APPS.find((app) => app.id === openedApp() && !app.soon);
  const linkedCount = (id: string) => ready(linked)?.[id] ?? 0;
  const matching = () => {
    const needle = query().trim().toLowerCase();
    return APPS.filter((app) => !needle || t(app.name).toLowerCase().includes(needle));
  };
  const subline = (app: AppEntry) => {
    const count = linkedCount(app.id);
    return `${t(app.method)} · ${count > 0 ? linkedLabel(app, count) : callToAction(app)}`;
  };

  return (
    <div class="grid h-full min-h-0 grid-cols-[minmax(15rem,21.5rem)_1fr] gap-4">
      <div class="flex min-h-0 flex-col gap-2">
        <label class="relative shrink-0">
          <Search
            size={14}
            aria-hidden="true"
            class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted"
          />
          <input
            {...NO_TEXT_ASSIST}
            type="search"
            aria-label={t("Search services")}
            placeholder={t("Search services")}
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            class={`${field} w-full pl-8`}
          />
        </label>
        <nav
          aria-label={t("Apps")}
          class={`${card} flex max-h-full min-h-0 flex-col gap-0.5 self-start overflow-y-auto p-1 w-full`}
        >
          <For each={matching()}>
            {(app) => (
              <button
                type="button"
                disabled={app.soon}
                title={t(app.tagline)}
                data-selected={opened()?.id === app.id ? "" : undefined}
                onClick={() => setOpenedApp(app.id)}
                class={`${listRow} h-11 shrink-0 px-2 text-text disabled:opacity-45`}
              >
                <Tile app={app} size={28} />
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="flex items-center gap-2 truncate font-medium">
                    {t(app.name)}
                    <Show when={app.soon}>
                      <Chip>{t("Soon")}</Chip>
                    </Show>
                  </span>
                  <span class="truncate font-mono text-mono text-muted">{subline(app)}</span>
                </span>
                <Show
                  when={linkedCount(app.id) > 0}
                  fallback={
                    <Show when={!app.soon}>
                      <span class="shrink-0 text-meta font-medium text-accent">
                        {callToAction(app)}
                      </span>
                    </Show>
                  }
                >
                  <span aria-hidden="true" class="mr-1 size-1.5 shrink-0 rounded-full bg-success" />
                  <span class="sr-only">{t("{count} linked", { count: linkedCount(app.id) })}</span>
                </Show>
              </button>
            )}
          </For>
        </nav>
      </div>
      <Show
        when={opened()}
        keyed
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
            aria-label={t(app.name)}
            class={`${card} relative flex min-h-0 flex-col gap-4 overflow-y-auto px-4.5 pt-4 pb-4.5`}
          >
            <div class="flex items-center gap-3">
              <Tile app={app} size={36} />
              <div class="min-w-0 flex-1">
                <h3 class="truncate text-[0.9375rem] font-semibold">{t(app.name)}</h3>
                <p class="truncate text-meta text-muted">
                  {linkedCount(app.id) > 0
                    ? t(
                        IS_MAC
                          ? "{linked} connected on this Mac"
                          : "{linked} connected on this device",
                        {
                          linked: linkedLabel(app, linkedCount(app.id)),
                        },
                      )
                    : t(app.tagline)}
                </p>
              </div>
              <span class="inline-flex h-6 shrink-0 items-center rounded-full border border-border px-2.5 text-meta text-muted">
                {t(app.method)}
              </span>
            </div>
            <AppPanel id={app.id} />
            {/* Forge and AI panels keep their guide inside "Advanced"; the others place it themselves. */}
            <Show
              when={
                !FORGE_APPS.includes(app.id) && app.id !== "ai" && !GUIDE_INSIDE.includes(app.id)
              }
            >
              <GuideLauncher id={app.id} />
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
