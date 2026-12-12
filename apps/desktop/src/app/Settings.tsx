import { Tabs } from "@kobalte/core/tabs";
import Bell from "lucide-solid/icons/bell";
import CircleUser from "lucide-solid/icons/circle-user";
import Database from "lucide-solid/icons/database";
import Info from "lucide-solid/icons/info";
import Keyboard from "lucide-solid/icons/keyboard";
import LayoutGrid from "lucide-solid/icons/layout-grid";
import Palette from "lucide-solid/icons/palette";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import { createResource, createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { commands as ipc } from "../bindings";
import { t } from "../i18n";
import type { Command } from "../keymap/keymap";
import {
  chordFromEvent,
  isCustomized,
  keysFor,
  resetAllShortcuts,
  resetShortcut,
  setShortcut,
} from "../keymap/overrides";
import { Card } from "../ui/Card";
import { Dialog } from "../ui/Dialog";
import { card, iconButton, smallButton } from "../ui/inputs";
import { LIST_KEYS } from "../ui/List";
import { OrbitRing } from "../ui/OrbitRing";
import { SectionHeader } from "../ui/SectionHeader";
import { Shortcut } from "../ui/Shortcut";
import { AboutSettings } from "./AboutSettings";
import { AccountSettings } from "./AccountSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { AppsSettings } from "./AppsSettings";
import { ready } from "./blocks";
import { CopyBlock } from "./ClaudeSettings";
import { MoveDataCard, StorageCard } from "./DataSettings";
import { errorMessage } from "./errors";
import { NotesFolderNotice } from "./NotesFolderNotice";
import { NotificationSettingsPanel } from "./NotificationSettings";
import {
  setOpenedApp,
  setSettingsOpen,
  setSettingsSection,
  settingsOpen,
  settingsSection,
} from "./state";
import { BOARD_KEYS } from "./TaskBoard";

const SECTIONS = [
  { value: "account", label: "Orbit account", icon: CircleUser },
  { value: "appearance", label: "Appearance", icon: Palette },
  { value: "shortcuts", label: "Shortcuts", icon: Keyboard },
  { value: "notifications", label: "Notifications", icon: Bell },
  { value: "apps", label: "Apps", icon: LayoutGrid },
  { value: "data", label: "Data", icon: Database },
  { value: "about", label: "About", icon: Info },
] as const;

export function SettingsDialog(props: { commands: readonly Command[] }): JSX.Element {
  const current = () => SECTIONS.find((section) => section.value === settingsSection());
  return (
    <Dialog
      open={settingsOpen()}
      onOpenChange={setSettingsOpen}
      title={t("Settings")}
      icon={<OrbitRing size={18} />}
      crumb={t(current()?.label ?? "Settings")}
      class="flex h-[min(50rem,84vh)] max-w-[73.75rem] flex-col overflow-hidden px-5 pt-3"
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
                  class="flex h-8 items-center gap-2.5 rounded-key px-2.5 text-left text-row text-muted outline-none hover:bg-hover hover:text-text data-[selected]:bg-selected data-[selected]:font-medium data-[selected]:text-text"
                >
                  <Dynamic component={section.icon} size={15} />
                  {t(section.label)}
                </Tabs.Trigger>
              )}
            </For>
          </Tabs.List>
          <p class="mt-auto px-1 text-meta text-muted">
            {t("Mouse first. Shortcuts are on the right of each menu.")}
          </p>
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto bg-bg p-6">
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

  return (
    <section aria-label={t("Keyboard shortcuts")} class="flex flex-col gap-4">
      <div class="flex items-start justify-between gap-4">
        <p class="text-row text-muted">
          {t(
            "Click “Edit”, then type the new combination, or two letters for a sequence (e.g. g then h). Esc cancels. These settings are specific to this device.",
          )}
        </p>
        <button
          type="button"
          class={`${smallButton} shrink-0 whitespace-nowrap`}
          onClick={() => resetAllShortcuts()}
        >
          <RotateCcw size={12} /> {t("Reset all")}
        </button>
      </div>
      <Show when={message()}>
        <p role="alert" class="text-meta text-danger">
          {message()}
        </p>
      </Show>
      <div class="columns-2 gap-6">
        <For each={groups()}>
          {(group) => (
            <div class="mb-4 flex break-inside-avoid flex-col gap-1.5">
              <SectionHeader plain title={group} />
              <ul class={`${card} flex flex-col divide-y divide-border`}>
                <For each={bindable().filter((command) => command.group === group)}>
                  {(command) => (
                    <li class="flex h-9 items-center gap-2 pr-1.5 pl-3 text-row">
                      <span class="flex-1 truncate">{command.title}</span>
                      <Show
                        when={recording() === command.id}
                        fallback={
                          <span class="flex gap-1.5">
                            <For each={keysFor(command) ?? []}>
                              {(keys) => <Shortcut keys={keys} />}
                            </For>
                          </span>
                        }
                      >
                        <span class="text-meta text-accent">{t("Type the shortcut…")}</span>
                      </Show>
                      <button
                        type="button"
                        class="inline-flex h-7 items-center rounded-key px-2 text-meta text-muted hover:bg-hover hover:text-text disabled:opacity-50"
                        onClick={() => record(command)}
                        disabled={recording() !== null}
                      >
                        {t("Edit")}
                      </button>
                      <Show when={isCustomized(command.id)}>
                        <button
                          type="button"
                          class={`${iconButton} size-7`}
                          aria-label={t("Reset {title}", { title: command.title })}
                          onClick={() => resetShortcut(command.id)}
                        >
                          <RotateCcw size={12} />
                        </button>
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
            </div>
          )}
        </For>
      </div>
    </section>
  );
}

/** Where docs live as Markdown files, and a way to move that folder. */
function NotesFolder(): JSX.Element {
  const [folder, { mutate }] = createResource(() => ipc.notesFolder());
  const [error, setError] = createSignal<string | null>(null);
  const move = async () => {
    try {
      const moved = await ipc.moveNotesFolder();
      if (moved !== null) mutate(moved);
      setError(null);
    } catch (failure) {
      console.error("move_notes_folder failed", failure);
      setError(errorMessage(failure, t("Couldn't move the notes folder.")));
    }
  };
  return (
    <div class="flex flex-col gap-1.5">
      <NotesFolderNotice />
      <Show
        when={ready(folder)}
        fallback={
          <p class="text-meta text-muted">
            {t("No notes folder yet: docs are kept in the database until you pick one.")}
          </p>
        }
      >
        {(path) => <CopyBlock label={t("Notes folder (Markdown)")} text={path()} />}
      </Show>
      <p class="text-meta text-muted">
        {t(
          "Every doc is also a .md file in this folder: edit it in any editor, Orbit merges the changes and syncs them. Task descriptions stay in the database.",
        )}
      </p>
      <div>
        <button type="button" class={smallButton} onClick={() => void move()}>
          {ready(folder) ? t("Move…") : t("Choose…")}
        </button>
      </div>
      <Show when={error()}>{(message) => <p class="text-meta text-danger">{message()}</p>}</Show>
    </div>
  );
}

function DataSettings(): JSX.Element {
  const [info] = createResource(() => ipc.appInfo());
  return (
    <div class="grid grid-cols-2 items-start gap-5">
      <div class="flex flex-col gap-5">
        <StorageCard />
        <Show when={ready(info)}>
          {(current) => (
            <Card class="flex flex-col gap-3" aria-label={t("Database (SQLite)")}>
              <SectionHeader
                plain
                title={t("On this device")}
                action={
                  <span class="font-mono text-mono text-muted">Orbit {current().version}</span>
                }
              />
              <CopyBlock label={t("Database (SQLite)")} text={current().database_path} />
              <p class="text-meta text-muted">
                {t(
                  "The database stays on this device; to back it up, copy this file while the app is closed. Sync (Settings › Account) never sends mail or agent conversations.",
                )}
              </p>
            </Card>
          )}
        </Show>
      </div>
      <div class="flex flex-col gap-5">
        <MoveDataCard />
        <Card class="flex flex-col gap-3" aria-label={t("Notes folder (Markdown)")}>
          <SectionHeader plain title={t("Notes")} />
          <NotesFolder />
        </Card>
      </div>
    </div>
  );
}
