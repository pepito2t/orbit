import { For, type JSX } from "solid-js";
import type { Command } from "../keymap/keymap";
import { Dialog } from "../ui/Dialog";
import { LIST_KEYS } from "../ui/List";
import { Shortcut } from "../ui/Shortcut";
import { HOME_KEYS } from "./HomeView";
import { helpOpen, setHelpOpen } from "./state";
import { BOARD_KEYS } from "./TaskBoard";

interface HelpEntry {
  title: string;
  keys: string[];
}

export function helpGroups(commands: readonly Command[]): [string, HelpEntry[]][] {
  const groups = new Map<string, HelpEntry[]>();
  for (const command of commands) {
    if (!command.keys?.length) continue;
    const entries = groups.get(command.group) ?? [];
    entries.push({ title: command.title, keys: command.keys });
    groups.set(command.group, entries);
  }
  groups.set("Liste", LIST_KEYS);
  groups.set("Kanban", BOARD_KEYS);
  groups.set("Home", HOME_KEYS);
  return [...groups];
}

export function HelpDialog(props: { commands: readonly Command[] }): JSX.Element {
  return (
    <Dialog
      open={helpOpen()}
      onOpenChange={setHelpOpen}
      title="Raccourcis clavier"
      class="max-w-3xl p-5"
    >
      <div class="grid grid-cols-2 gap-x-8 gap-y-5">
        <For each={helpGroups(props.commands)}>
          {([group, entries]) => (
            <section>
              <h3 class="mb-1.5 text-xs font-medium text-muted">{group}</h3>
              <ul class="flex flex-col">
                <For each={entries}>
                  {(entry) => (
                    <li class="flex h-7 items-center justify-between gap-4">
                      <span>{entry.title}</span>
                      <span class="flex gap-1.5">
                        <For each={entry.keys}>{(keys) => <Shortcut keys={keys} />}</For>
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          )}
        </For>
      </div>
    </Dialog>
  );
}
