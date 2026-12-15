import { Tabs } from "@kobalte/core/tabs";
import Bell from "lucide-solid/icons/bell";
import CircleUser from "lucide-solid/icons/circle-user";
import Database from "lucide-solid/icons/database";
import Info from "lucide-solid/icons/info";
import Keyboard from "lucide-solid/icons/keyboard";
import Layers from "lucide-solid/icons/layers";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import Sun from "lucide-solid/icons/sun";
import { createResource, createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { commands as ipc } from "../bindings";
import { t } from "../i18n";
import { type Command, formatBinding } from "../keymap/keymap";
import {
  chordFromEvent,
  isCustomized,
  keysFor,
  resetAllShortcuts,
  resetShortcut,
  setShortcut,
} from "../keymap/overrides";
import { Avatar } from "../ui/Avatar";
import { Dialog } from "../ui/Dialog";
import { card, iconButton, smallButton } from "../ui/inputs";
import { BOARD_KEYS } from "../ui/KanbanBoard";
import { Kbd } from "../ui/Kbd";
import { LIST_KEYS } from "../ui/List";
import { OrbitRing } from "../ui/OrbitRing";
import { SectionHeader } from "../ui/SectionHeader";
import { AboutSettings } from "./AboutSettings";
import { AccountSettings } from "./AccountSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { AppsSettings } from "./AppsSettings";
import { ready } from "./blocks";
import { DataSettings } from "./DataSettings";
import { NotificationSettingsPanel } from "./NotificationSettings";
import {
  setOpenedApp,
  setSettingsOpen,
  setSettingsSection,
  settingsOpen,
  settingsSection,
} from "./state";

const SECTIONS = [
  { value: "account", label: "Orbit account", icon: CircleUser },
  { value: "appearance", label: "Appearance", icon: Sun },
  { value: "shortcuts", label: "Shortcuts", icon: Keyboard },
  { value: "notifications", label: "Notifications", icon: Bell },
  { value: "apps", label: "Apps", icon: Layers },
  { value: "data", label: "Data", icon: Database },
  { value: "about", label: "About", icon: Info },
] as const;

export function SettingsDialog(props: { commands: readonly Command[] }): JSX.Element {
  const current = () => SECTIONS.find((section) => section.value === settingsSection());
  const [user] = createResource(
    () => settingsOpen() || undefined,
    () => ipc.currentUser(),
  );
  return (
    <Dialog
      open={settingsOpen()}
      onOpenChange={setSettingsOpen}
      title={t("Settings")}
      icon={<OrbitRing size={18} />}
      crumb={t(current()?.label ?? "Settings")}
      actions={
        <Show when={ready(user)}>
          {(signedIn) => (
            <span class="mr-1 flex min-w-0 items-center gap-2 text-row text-muted">
              <Avatar
                name={signedIn().name ?? signedIn().login}
                src={signedIn().avatar}
                size={20}
              />
              <span class="truncate">{signedIn().email ?? `@${signedIn().login}`}</span>
            </span>
          )}
        </Show>
      }
      // The dialog wrapper starts 12vh down; settings sit centred, 50 px from the window's top.
      class="mt-[calc(50px-12vh)] flex h-[min(50rem,calc(100vh-100px))] max-w-[73.75rem] flex-col overflow-hidden px-5 pt-3"
    >
      <Tabs
        orientation="vertical"
        value={settingsSection()}
        onChange={(section) => {
          setSettingsSection(section);
          if (section === "apps") setOpenedApp(null);
        }}
        class="-mx-5 flex min-h-0 flex-1 border-t border-border"
      >
        <div class="flex w-57 shrink-0 flex-col border-r border-border bg-elev-1 p-2.5">
          <Tabs.List class="flex flex-col gap-0.5">
            <For each={SECTIONS}>
              {(section) => (
                <Tabs.Trigger
                  value={section.value}
                  autofocus={section.value === settingsSection()}
                  class="group/tab flex h-8 items-center gap-2.5 rounded-key px-2.5 text-left text-row text-muted outline-none hover:bg-hover hover:text-text data-[selected]:bg-selected data-[selected]:font-medium data-[selected]:text-text"
                >
                  <Dynamic
                    component={section.icon}
                    size={15}
                    class="group-data-[selected]/tab:text-accent"
                  />
                  {t(section.label)}
                </Tabs.Trigger>
              )}
            </For>
          </Tabs.List>
          <p class="mt-auto px-1 text-meta text-muted">
            {settingsSection() === "apps"
              ? t(
                  "Each service signs in its own way. Orbit never stores a password, only the token the service hands back.",
                )
              : t("Mouse first. Shortcuts are on the right of each menu.")}
          </p>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto bg-bg px-6 pt-4.5 pb-6">
          <Tabs.Content value="appearance">
            <AppearanceSettings />
          </Tabs.Content>
          <Tabs.Content value="shortcuts">
            <ShortcutSettings commands={props.commands} />
          </Tabs.Content>
          <Tabs.Content value="notifications">
            <NotificationSettingsPanel />
          </Tabs.Content>
          <Tabs.Content value="apps" class="h-full">
            <AppsSettings />
          </Tabs.Content>
          <Tabs.Content value="data">
            <DataSettings />
          </Tabs.Content>
          <Tabs.Content value="account">
            <AccountSettings />
          </Tabs.Content>
          <Tabs.Content value="about">
            <AboutSettings />
          </Tabs.Content>
        </div>
      </Tabs>
    </Dialog>
  );
}

/** Bindings the list and the board own; a command may not take them. */
const RESERVED = new Set(
  [...LIST_KEYS, ...BOARD_KEYS].flatMap((entry) => entry.keys).filter((keys) => keys !== "enter"),
);

/** Same keys, or one starts the other's sequence: "g" alone would always win over "g h". */
const clashes = (a: string, b: string): boolean =>
  a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);

function ShortcutSettings(props: { commands: readonly Command[] }): JSX.Element {
  const [recording, setRecording] = createSignal<string | null>(null);
  const [message, setMessage] = createSignal<string | null>(null);
  const bindable = () => props.commands.filter((command) => command.keys !== undefined);
  let stopRecording: (() => void) | null = null;
  onCleanup(() => stopRecording?.());

  const conflictWith = (id: string, binding: string) => {
    if (RESERVED.has(binding)) return t("list navigation");
    return props.commands.find(
      (command) =>
        command.id !== id && (keysFor(command) ?? []).some((keys) => clashes(keys, binding)),
    )?.title;
  };

  const record = (command: Command) => {
    setMessage(null);
    setRecording(command.id);
    let first: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (binding: string | null) => {
      stopRecording?.();
      setRecording(null);
      if (!binding) return;
      const taken = conflictWith(command.id, binding);
      if (taken) {
        setMessage(t("“{binding}” is already used by {taken}.", { binding, taken }));
        return;
      }
      setShortcut(command.id, [binding]);
    };

    // Capture phase: the key must reach neither the dialog (Esc) nor the global shortcuts.
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape" && !first && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        finish(null);
        return;
      }
      const chord = chordFromEvent(event);
      if (!chord) return;
      const isPlain = !chord.includes("mod+") && !chord.includes("alt+");
      if (first) {
        finish(`${first} ${chord}`);
      } else if (isPlain && /^[a-z]$/.test(chord)) {
        // A plain letter may start a sequence like "g h": wait briefly for a second key.
        first = chord;
        timer = setTimeout(() => finish(first), 900);
      } else {
        finish(chord);
      }
    };
    window.addEventListener("keydown", onKey, true);
    stopRecording = () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onKey, true);
      stopRecording = null;
    };
  };

  const groups = () => [...new Set(bindable().map((command) => command.group))];

  const anyCustomized = () => bindable().some((command) => isCustomized(command.id));
  /** Groups before this index go left: the first point where half the rows are placed. */
  const half = () => {
    const sizes = groups().map(
      (name) => bindable().filter((command) => command.group === name).length,
    );
    const total = sizes.reduce((sum, size) => sum + size, 0);
    let placed = 0;
    const index = sizes.findIndex((size) => {
      placed += size;
      return placed >= total / 2;
    });
    return index + 1;
  };

  const group = (name: string): JSX.Element => (
    <div class="flex flex-col gap-1.5">
      <SectionHeader plain title={name} />
      <ul class={`${card} flex flex-col divide-y divide-border`}>
        <For each={bindable().filter((command) => command.group === name)}>
          {(command) => (
            <li class="flex h-[2.125rem] items-center gap-2 pr-2 pl-3 text-row">
              <span class="flex-1 truncate">{command.title}</span>
              <Show when={isCustomized(command.id)}>
                <button
                  type="button"
                  class={`${iconButton} size-6`}
                  aria-label={t("Reset {title}", { title: command.title })}
                  title={t("Reset {title}", { title: command.title })}
                  onClick={() => resetShortcut(command.id)}
                >
                  <RotateCcw size={12} />
                </button>
              </Show>
              <button
                type="button"
                aria-label={t("Edit {title}", { title: command.title })}
                title={t("Click, then type the new shortcut")}
                onClick={() => record(command)}
                disabled={recording() !== null}
                class="-mr-1 flex h-7 items-center gap-1.5 rounded-key px-1 hover:bg-hover disabled:pointer-events-none"
              >
                <Show
                  when={recording() === command.id}
                  fallback={
                    <For each={keysFor(command) ?? []}>
                      {(keys, alternative) => (
                        <span class="flex items-center gap-1">
                          <Show when={alternative() > 0}>
                            <span class="text-meta text-muted">{t("or")}</span>
                          </Show>
                          <For each={formatBinding(keys)}>
                            {(chord, index) => (
                              <>
                                <Show when={index() > 0}>
                                  <span class="text-meta text-muted">{t("then")}</span>
                                </Show>
                                <For each={chord}>{(key) => <Kbd>{key}</Kbd>}</For>
                              </>
                            )}
                          </For>
                        </span>
                      )}
                    </For>
                  }
                >
                  <span class="text-meta text-accent">{t("Type the shortcut…")}</span>
                </Show>
              </button>
            </li>
          )}
        </For>
      </ul>
    </div>
  );

  return (
    <section aria-label={t("Keyboard shortcuts")} class="flex flex-col gap-3">
      <p class="flex items-center gap-3 text-row text-muted">
        <span class="flex-1">
          {t(
            "Every one of these has a visible button or a right-click menu. Shortcuts are the shortcut, not the only way in.",
          )}
        </span>
        <Show when={anyCustomized()}>
          <button
            type="button"
            class={`${smallButton} shrink-0 whitespace-nowrap`}
            onClick={() => resetAllShortcuts()}
          >
            <RotateCcw size={12} /> {t("Reset all")}
          </button>
        </Show>
      </p>
      <Show when={message()}>
        <p role="alert" class="text-meta text-danger">
          {message()}
        </p>
      </Show>
      <div class="grid grid-cols-2 items-start gap-8">
        <div class="flex flex-col gap-3">
          <For each={groups().slice(0, half())}>{group}</For>
        </div>
        <div class="flex flex-col gap-3">
          <For each={groups().slice(half())}>{group}</For>
          <p class="flex items-start gap-3 rounded-card bg-accent-soft px-4 py-3 text-row text-text">
            <Keyboard size={15} class="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            {t(
              "Shortcuts show up on the right of a menu item, and in the tooltip of its button. Nothing is discoverable only by keyboard.",
            )}
          </p>
        </div>
      </div>
    </section>
  );
}
