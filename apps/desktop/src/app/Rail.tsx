import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Plus from "lucide-solid/icons/plus";
import History from "lucide-solid/icons/rotate-ccw-clock";
import Settings from "lucide-solid/icons/settings";
import { createEffect, createMemo, createResource, For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { commands } from "../bindings";
import { t } from "../i18n";
import { motion } from "../theme/appearance";
import { Avatar } from "../ui/Avatar";
import { menuContent, menuItem } from "../ui/inputs";
import { openApps } from "./AppsSettings";
import { type Badge, trayAttention, useRailBadges } from "./badges";
import { dataVersion, displayTitle, ready } from "./blocks";
import { creatableKind } from "./commands";
import { focusedPane, goToHistory, type ModuleId, navigate, type Route } from "./layout";
import {
  isMessages,
  messagesBadge,
  messagesTarget,
  rememberMessenger,
  setSignedInMessengers,
} from "./messages";
import { isNotes, moduleMeta, RAIL_MODULES } from "./modules";
import { fileTitle } from "./plain-files";
import { layout, setCreateKind, setSettingsOpen, updateLayout } from "./state";
import { summaryOf } from "./summaries";
import { RowIcon } from "./tasks";
import { telegramBadge, useTelegramStatus } from "./telegram";
import { useWhatsAppStatus, whatsappBadge } from "./whatsapp";

interface RailButtonProps {
  title: string;
  active?: boolean;
  badge?: Badge | null;
  onClick: () => void;
  children: JSX.Element;
}

/** What a badge says to a screen reader. */
const badgeText = (badge: Badge | null | undefined): string => {
  if (!badge) return "";
  return badge.value === null
    ? `, ${t("something new")}`
    : `, ${t("{count} waiting", { count: badge.value })}`;
};

const railButton =
  "relative flex size-9 items-center justify-center rounded-tile text-muted transition-colors duration-[var(--dur)] hover:bg-hover hover:text-text aria-[current=page]:bg-selected aria-[current=page]:text-text data-[expanded]:bg-hover data-[expanded]:text-text";

function RailButton(props: RailButtonProps): JSX.Element {
  return (
    <button
      type="button"
      aria-label={t(props.title) + badgeText(props.badge)}
      title={t(props.title)}
      aria-current={props.active ? "page" : undefined}
      onClick={() => props.onClick()}
      class={railButton}
    >
      {props.children}
      <Show when={props.badge}>{(badge) => <RailBadge badge={badge()} />}</Show>
    </button>
  );
}

function RailBadge(props: { badge: Badge }): JSX.Element {
  const value = () => props.badge.value;
  return (
    <Show
      when={value()}
      fallback={<span class="absolute top-1.5 right-1.5 size-2 rounded-full bg-accent" />}
    >
      {(count) => (
        <span class="absolute top-0.5 right-0.5 flex min-w-4 items-center justify-center rounded-full bg-accent px-1 font-mono text-[0.5625rem] leading-4 font-medium text-accent-contrast ring-2 ring-bg">
          {count() > 99 ? "99+" : count()}
        </span>
      )}
    </Show>
  );
}

export function Rail(props: { activeModule?: ModuleId }): JSX.Element {
  // Notes carries the tasks badge, so either of its parts counts as seeing it.
  const badges = useRailBadges(() => (isNotes(props.activeModule) ? "tasks" : props.activeModule));
  const telegram = useTelegramStatus();
  const whatsapp = useWhatsAppStatus();
  const [forgeAccounts] = createResource(dataVersion, () => commands.forgeAccounts());
  const github = () => ready(forgeAccounts)?.find((account) => account.kind === "github");
  const signedIn = createMemo(() => ({
    ...(whatsapp()?.signed_in ? { whatsapp: whatsapp()?.unread ?? 0 } : {}),
    ...(telegram()?.signed_in ? { telegram: telegram()?.unread ?? 0 } : {}),
  }));
  createEffect(() => setSignedInMessengers(signedIn()));
  // Messages shows in the rail once WhatsApp or Telegram is signed in.
  const modules = () =>
    RAIL_MODULES.filter((module) => !isMessages(module.id) || Object.keys(signedIn()).length > 0);
  const sameEntry = (a: ModuleId, b: ModuleId | undefined) =>
    a === b || (isNotes(a) && isNotes(b)) || (isMessages(a) && isMessages(b));

  createEffect(() => {
    if (isMessages(props.activeModule)) rememberMessenger(props.activeModule);
  });

  const moduleBadge = (id: ModuleId): Badge | null =>
    isMessages(id) ? messagesBadge(isMessages(props.activeModule)) : badges.badge(id);

  const trayColor = createMemo(() =>
    trayAttention({
      ...Object.fromEntries(
        modules()
          .filter((module) => !isMessages(module.id))
          .map((module) => [module.id, badges.badge(module.id)]),
      ),
      whatsapp: whatsappBadge(whatsapp()?.unread, props.activeModule === "whatsapp"),
      telegram: telegramBadge(telegram()?.unread, props.activeModule === "telegram"),
      agents: badges.badge("agents"),
    }),
  );

  createEffect(() => {
    const animate =
      motion() !== "reduce" &&
      !(typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
    commands.setTrayAttention(trayColor(), animate).catch((error: unknown) => {
      console.warn("cannot color the menu bar icon", error);
    });
  });

  return (
    <nav aria-label={t("Modules")} class="flex w-14 shrink-0 flex-col items-center gap-1 py-2">
      <RailButton title="Create" onClick={() => setCreateKind(creatableKind() ?? "doc")}>
        <Plus size={17} />
      </RailButton>
      <For each={modules()}>
        {(module) => (
          <RailButton
            title={module.label}
            active={sameEntry(module.id, props.activeModule)}
            badge={moduleBadge(module.id)}
            onClick={() => {
              const target = isMessages(module.id) ? messagesTarget() : module.id;
              updateLayout((current) => navigate(current, { type: "module", module: target }));
            }}
          >
            <Dynamic component={module.icon} size={17} />
          </RailButton>
        )}
      </For>
      <div class="mt-auto flex flex-col gap-1 border-t border-border pt-2">
        <HistoryMenu />
        <RailButton title="Settings" onClick={() => setSettingsOpen(true)}>
          <Settings size={17} />
        </RailButton>
        <Show when={github()}>
          {(account) => (
            <RailButton title={`GitHub · ${account().login}`} onClick={() => openApps("github")}>
              <Avatar name={account().name ?? account().login} src={account().avatar} size={24} />
            </RailButton>
          )}
        </Show>
      </div>
    </nav>
  );
}

function RouteLabel(props: { route: Route }): JSX.Element {
  return (
    <Show
      when={props.route.type === "block" ? props.route.id : null}
      fallback={
        <Show
          when={props.route.type === "module" ? props.route.module : null}
          fallback={
            <span class="truncate">
              {props.route.type === "file" ? fileTitle(props.route.path) : ""}
            </span>
          }
        >
          {(module) => (
            <>
              <Dynamic
                component={moduleMeta(module()).icon}
                size={14}
                class="shrink-0 text-muted"
              />
              <span class="truncate">{moduleMeta(module()).label}</span>
            </>
          )}
        </Show>
      }
    >
      {(id) => (
        <Show
          when={summaryOf(id())?.block}
          fallback={<span class="truncate text-muted">{t("Untitled")}</span>}
        >
          {(block) => (
            <>
              <RowIcon id={block().id} kind={block().kind} size={14} />
              <span class="truncate">{displayTitle(block())}</span>
            </>
          )}
        </Show>
      )}
    </Show>
  );
}

/** The focused pane's back / forward history, newest first: one click goes back to any of it. */
function HistoryMenu(): JSX.Element {
  const entries = () => {
    const pane = focusedPane(layout);
    if (!pane) return [];
    return pane.history
      .map((route, index) => ({ route, index, current: index === pane.index }))
      .reverse();
  };
  return (
    <DropdownMenu placement="right-end">
      <DropdownMenu.Trigger aria-label={t("History")} title={t("History")} class={railButton}>
        <History size={17} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={`${menuContent} max-w-72`}>
          <For each={entries()}>
            {(entry) => (
              <DropdownMenu.Item
                class={`${menuItem} aria-[current=true]:bg-selected`}
                aria-current={entry.current}
                onSelect={() => updateLayout((current) => goToHistory(current, entry.index))}
              >
                <RouteLabel route={entry.route} />
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}
