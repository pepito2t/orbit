import Command from "lucide-solid/icons/command";
import Keyboard from "lucide-solid/icons/keyboard";
import Moon from "lucide-solid/icons/moon";
import Plus from "lucide-solid/icons/plus";
import Settings from "lucide-solid/icons/settings";
import Sun from "lucide-solid/icons/sun";
import { For, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { t } from "../i18n";
import { formatBinding } from "../keymap/keymap";
import { theme, toggleTheme } from "../theme/theme";
import { creatableKind } from "./commands";
import { type ModuleId, navigate } from "./layout";
import { MODULES } from "./modules";
import { NotificationBell } from "./Notifications";
import { setCreateKind, setHelpOpen, setPaletteOpen, setSettingsOpen, updateLayout } from "./state";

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
  onClick: () => void;
  children: JSX.Element;
}

function RailButton(props: RailButtonProps): JSX.Element {
  return (
    <button
      type="button"
      aria-label={label(props.title, props.keys)}
      title={label(props.title, props.keys)}
      aria-current={props.active ? "page" : undefined}
      onClick={() => props.onClick()}
      class="flex size-9 items-center justify-center rounded-lg text-muted transition-colors duration-100 hover:bg-elev-2 hover:text-text aria-[current=page]:bg-elev-2 aria-[current=page]:text-text"
    >
      {props.children}
    </button>
  );
}

export function Rail(props: { activeModule?: ModuleId }): JSX.Element {
  const activeModule = () => props.activeModule;

  return (
    <nav aria-label={t("Modules")} class="flex w-13 shrink-0 flex-col items-center gap-1 py-2">
      <RailButton title="Create" keys="c" onClick={() => setCreateKind(creatableKind() ?? "doc")}>
        <Plus size={18} />
      </RailButton>
      <RailButton title="Command palette" keys="mod+k" onClick={() => setPaletteOpen(true)}>
        <Command size={17} />
      </RailButton>
      <div class="my-1 h-px w-6 bg-border" />
      <For each={MODULES}>
        {(module) => (
          <RailButton
            title={module.label}
            keys={module.goKeys}
            active={activeModule() === module.id}
            onClick={() =>
              updateLayout((current) => navigate(current, { type: "module", module: module.id }))
            }
          >
            <Dynamic component={module.icon} size={17} />
          </RailButton>
        )}
      </For>
      <div class="mt-auto flex flex-col gap-1">
        <RailButton title="Light / dark theme" onClick={toggleTheme}>
          {theme() === "dark" ? <Moon size={16} /> : <Sun size={16} />}
        </RailButton>
        <RailButton title="Shortcuts" keys="?" onClick={() => setHelpOpen(true)}>
          <Keyboard size={17} />
        </RailButton>
        <NotificationBell />
        <RailButton title="Settings" keys="mod+," onClick={() => setSettingsOpen(true)}>
          <Settings size={17} />
        </RailButton>
      </div>
    </nav>
  );
}
