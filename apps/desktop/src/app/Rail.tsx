import Moon from "lucide-solid/icons/moon";
import Plus from "lucide-solid/icons/plus";
import Settings from "lucide-solid/icons/settings";
import Sun from "lucide-solid/icons/sun";
import { createEffect, createMemo, createResource, For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { commands } from "../bindings";
import { t } from "../i18n";
import { motion } from "../theme/appearance";
import { theme, toggleTheme } from "../theme/theme";
import { Avatar } from "../ui/Avatar";
import { openApps } from "./AppsSettings";
import { type Badge, trayAttention, useRailBadges } from "./badges";
import { dataVersion, ready } from "./blocks";
import { creatableKind } from "./commands";
import { type ModuleId, navigate } from "./layout";
import { isNotes, RAIL_MODULES } from "./modules";
import { setCreateKind, setSettingsOpen, updateLayout } from "./state";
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

function RailButton(props: RailButtonProps): JSX.Element {
  return (
    <button
      type="button"
      aria-label={t(props.title) + badgeText(props.badge)}
      title={t(props.title)}
      aria-current={props.active ? "page" : undefined}
      onClick={() => props.onClick()}
      class="relative flex size-9 items-center justify-center rounded-tile text-muted transition-colors duration-[var(--dur)] hover:bg-hover hover:text-text aria-[current=page]:bg-selected aria-[current=page]:text-text"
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
      fallback={
        <span
          class="absolute top-1.5 right-1.5 size-2 rounded-full"
          classList={{ "bg-accent": !props.badge.danger, "bg-danger": props.badge.danger }}
        />
      }
    >
      {(count) => (
        <span
          class="absolute top-0.5 right-0.5 flex min-w-4 items-center justify-center rounded-full px-1 font-mono text-[0.5625rem] leading-4 font-medium ring-2 ring-bg"
          classList={{
            "bg-accent text-accent-contrast": !props.badge.danger,
            "bg-danger text-accent-contrast": props.badge.danger,
          }}
        >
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
  // Telegram and WhatsApp show in the rail once signed in.
  const modules = () =>
    RAIL_MODULES.filter(
      (module) =>
        (module.id !== "telegram" || telegram()?.signed_in) &&
        (module.id !== "whatsapp" || whatsapp()?.signed_in),
    );

  const moduleBadge = (id: ModuleId): Badge | null =>
    id === "telegram"
      ? telegramBadge(telegram()?.unread, props.activeModule === "telegram")
      : id === "whatsapp"
        ? whatsappBadge(whatsapp()?.unread, props.activeModule === "whatsapp")
        : badges.badge(id);

  const trayColor = createMemo(() =>
    trayAttention(
      Object.fromEntries(
        [...modules().map((module) => module.id), "agents" as const].map((id) => [
          id,
          id === "agents" ? badges.badge(id) : moduleBadge(id),
        ]),
      ),
    ),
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
      <div class="my-1 h-px w-6 bg-border" />
      <For each={modules()}>
        {(module) => (
          <RailButton
            title={module.label}
            active={
              props.activeModule === module.id ||
              (isNotes(module.id) && isNotes(props.activeModule))
            }
            badge={moduleBadge(module.id)}
            onClick={() =>
              updateLayout((current) => navigate(current, { type: "module", module: module.id }))
            }
          >
            <Dynamic component={module.icon} size={17} />
          </RailButton>
        )}
      </For>
      <div class="mt-auto flex flex-col gap-1 border-t border-border pt-2">
        <RailButton title="Light / dark theme" onClick={toggleTheme}>
          {theme() === "dark" ? <Moon size={17} /> : <Sun size={17} />}
        </RailButton>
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
