import { For, type JSX, Show } from "solid-js";
import { EX_COMMANDS } from "../command/ex";
import { t } from "../i18n";
import type { Command } from "../keymap/keymap";
import { Dialog } from "../ui/Dialog";
import { LIST_KEYS } from "../ui/List";
import { Shortcut } from "../ui/Shortcut";
import { AGENT_KEYS } from "./AgentsView";
import { CALENDAR_KEYS } from "./CalendarView";
import { DRIVE_KEYS } from "./DriveView";
import { FORGE_KEYS } from "./ForgeView";
import { GIT_KEYS } from "./GitView";
import { HOME_KEYS } from "./HomeView";
import { THREAD_KEYS } from "./MailThread";
import { MAIL_KEYS } from "./MailView";
import { REVIEW_KEYS } from "./PullReview";
import { helpOpen, setHelpOpen } from "./state";
import { BOARD_KEYS } from "./TaskBoard";

interface HelpEntry {
  title: string;
  keys: string[];
  /** For ex commands: what to type after ":". */
  usage?: string;
}

export function helpGroups(commands: readonly Command[]): [string, HelpEntry[]][] {
  const groups = new Map<string, HelpEntry[]>();
  for (const command of commands) {
    if (!command.keys?.length) continue;
    const entries = groups.get(command.group) ?? [];
    entries.push({ title: command.title, keys: command.keys });
    groups.set(command.group, entries);
  }
  groups.set("List", LIST_KEYS);
  groups.set("Board", BOARD_KEYS);
  groups.set(
    "Command line (:)",
    EX_COMMANDS.map((command) => ({ title: command.description, keys: [], usage: command.usage })),
  );
  groups.set("Home", HOME_KEYS);
  groups.set("Mail", MAIL_KEYS);
  groups.set("Calendar", CALENDAR_KEYS);
  groups.set("Drive", DRIVE_KEYS);
  groups.set("Forges", [...FORGE_KEYS, ...GIT_KEYS]);
  groups.set("Pull request review", REVIEW_KEYS);
  groups.set("Agents", AGENT_KEYS);
  groups.set("Conversation", THREAD_KEYS);
  return [...groups];
}

export function HelpDialog(props: { commands: readonly Command[] }): JSX.Element {
  return (
    <Dialog
      open={helpOpen()}
      onOpenChange={setHelpOpen}
      title={t("Keyboard shortcuts")}
      class="max-w-3xl p-5"
    >
      <div class="grid grid-cols-2 gap-x-8 gap-y-5">
        <For each={helpGroups(props.commands)}>
          {([group, entries]) => (
            <section>
              <h3 class="mb-1.5 text-xs font-medium text-muted">{t(group)}</h3>
              <ul class="flex flex-col">
                <For each={entries}>
                  {(entry) => (
                    <li class="flex h-7 items-center justify-between gap-4">
                      <span>{t(entry.title)}</span>
                      <span class="flex gap-1.5">
                        <For each={entry.keys}>{(keys) => <Shortcut keys={keys} />}</For>
                        <Show when={entry.usage}>
                          {(usage) => <code class="font-mono text-xs text-muted">{usage()}</code>}
                        </Show>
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
