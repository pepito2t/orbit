import Command from "lucide-solid/icons/command";
import Keyboard from "lucide-solid/icons/keyboard";
import Moon from "lucide-solid/icons/moon";
import Plus from "lucide-solid/icons/plus";
import Settings from "lucide-solid/icons/settings";
import Sun from "lucide-solid/icons/sun";
import { For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { t } from "../i18n";
import { formatBinding } from "../keymap/keymap";
import { shortcutFor } from "../keymap/overrides";
import { theme, toggleTheme } from "../theme/theme";
import { type Badge, useRailBadges } from "./badges";
import { creatableKind } from "./commands";
import { type ModuleId, navigate } from "./layout";
import { MODULES } from "./modules";
import { NotificationBell } from "./Notifications";
import { setCreateKind, setHelpOpen, setPaletteOpen, setSettingsOpen, updateLayout } from "./state";
import { WebAppIcon } from "./WebAppView";
import { openWebApp, webApps } from "./web-apps";

const label = (title: string, keys?: string) =>
  keys
    ? `${t(title)} (${formatBinding(keys)
        .map((chord) => chord.join(""))
        .join(" ")})`
    : t(title);

interface RailButtonProps {
  title: string;
  keys?: string;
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
      aria-label={label(props.title, props.keys) + badgeText(props.badge)}
      title={label(props.title, props.keys)}
      aria-current={props.active ? "page" : undefined}
      onClick={() => props.onClick()}
      class="relative flex size-9 items-center justify-center rounded-lg text-muted transition-colors duration-100 hover:bg-elev-2 hover:text-text aria-[current=page]:bg-elev-2 aria-[current=page]:text-text"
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
          class="absolute top-0.5 right-0.5 flex min-w-4 items-center justify-center rounded-full px-1 text-[0.625rem] leading-4 font-medium"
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

export function Rail(props: { activeModule?: ModuleId; activeWebApp?: string }): JSX.Element {
  const activeModule = () => props.activeModule;
  const badges = useRailBadges(activeModule, () => props.activeWebApp);

  return (
    <nav aria-label={t("Modules")} class="flex w-13 shrink-0 flex-col items-center gap-1 py-2">
      <RailButton
        title="Create"
        keys={shortcutFor("create", "c")}
        onClick={() => setCreateKind(creatableKind() ?? "doc")}
      >
        <Plus size={18} />
      </RailButton>
      <RailButton
        title="Command palette"
        keys={shortcutFor("palette.toggle", "mod+k")}
        onClick={() => setPaletteOpen(true)}
      >
        <Command size={17} />
      </RailButton>
      <div class="my-1 h-px w-6 bg-border" />
      <For each={MODULES}>
        {(module) => (
          <RailButton
            title={module.label}
            keys={shortcutFor(`go.${module.id}`, module.goKeys)}
            active={activeModule() === module.id}
            badge={badges.badge(module.id)}
            onClick={() =>
              updateLayout((current) => navigate(current, { type: "module", module: module.id }))
            }
          >
            <Dynamic component={module.icon} size={17} />
          </RailButton>
        )}
      </For>
      <Show when={webApps().length > 0}>
        <div class="my-1 h-px w-6 bg-border" />
      </Show>
      <For each={webApps()}>
        {(app) => (
          <RailButton
            title={app.name}
            active={props.activeWebApp === app.id}
            badge={badges.webAppBadge(app.id)}
            onClick={() => openWebApp(app.id)}
          >
            <WebAppIcon app={app} size={18} />
          </RailButton>
        )}
      </For>
      <div class="mt-auto flex flex-col gap-1">
        <RailButton title="Light / dark theme" onClick={toggleTheme}>
          {theme() === "dark" ? <Moon size={16} /> : <Sun size={16} />}
        </RailButton>
        <RailButton
          title="Shortcuts"
          keys={shortcutFor("help.open", "?")}
          onClick={() => setHelpOpen(true)}
        >
          <Keyboard size={17} />
        </RailButton>
        <NotificationBell unread={badges.unread()} dot={badges.bellDot()} />
        <RailButton
          title="Settings"
          keys={shortcutFor("settings.open", "mod+,")}
          onClick={() => setSettingsOpen(true)}
        >
          <Settings size={17} />
        </RailButton>
      </div>
    </nav>
  );
}
