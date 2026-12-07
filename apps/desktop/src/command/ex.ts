import { notifyDataChanged } from "../app/blocks";
import { back, closeFocused, forward, navigate, openInNewPane, splitFocused } from "../app/layout";
import {
  activeRoute,
  layout,
  openBlock,
  pushUndo,
  setCreateKind,
  setHelpOpen,
  setNotificationsOpen,
  setSettingsOpen,
  setSidebarOpen,
  updateLayout,
} from "../app/state";
import { commands as ipc } from "../bindings";
import { t } from "../i18n";
import { applyTheme } from "../theme/theme";

export interface ParsedEx {
  name: string;
  bang: boolean;
  args: string;
}

/** ":vs! Plan de lancement" → { name: "vs", bang: true, args: "Plan de lancement" }. */
export function parseEx(input: string): ParsedEx | null {
  const match = /^:?\s*([a-zA-Z]+)(!?)\s*(.*)$/s.exec(input.trim());
  if (!match) return null;
  return {
    name: (match[1] ?? "").toLowerCase(),
    bang: match[2] === "!",
    args: (match[3] ?? "").trim(),
  };
}

/** What a command did, shown under the command line like vim's message area. */
export interface ExResult {
  message?: string;
  error?: boolean;
}

interface ExCommand {
  names: string[];
  usage: string;
  description: string;
  /** Command-name completion only offers the first name. */
  run: (args: string, bang: boolean) => Promise<ExResult> | ExResult;
  /** Completes the argument with block titles (`:e`, `:vs`…). */
  completesTitles?: boolean;
}

/** Best match for a title: exact (ignoring case and accents) first, then the top result. */
async function findBlock(title: string) {
  const found = await ipc.searchBlocks(title, 10);
  const plain = (text: string) =>
    text
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
  return found.find((block) => plain(block.title) === plain(title)) ?? found[0];
}

async function openByTitle(title: string, inNewPane: boolean): Promise<ExResult> {
  const block = await findBlock(title);
  if (!block) return { message: t("No block is called “{title}”.", { title }), error: true };
  openBlock(block.id, inNewPane);
  return {};
}

async function createAndOpen(kind: "doc" | "task", title: string): Promise<ExResult> {
  if (!title) {
    setCreateKind(kind);
    return {};
  }
  const block = await ipc.createBlock(kind, title);
  notifyDataChanged();
  openBlock(block.id, false);
  return {
    message: t(kind === "task" ? "Task created: {title}" : "Doc created: {title}", { title }),
  };
}

function currentBlockId(): string | null {
  const route = activeRoute();
  return route?.type === "block" ? route.id : null;
}

async function setCurrentTaskDone(): Promise<ExResult> {
  const id = currentBlockId();
  if (!id) return { message: t("Open a task first."), error: true };
  const [summary] = await ipc.blockSummaries([id]);
  if (summary?.block.kind !== "task")
    return { message: t("This block is not a task."), error: true };
  const previous = summary.status ?? "todo";
  await ipc.setTaskStatus(id, "done");
  notifyDataChanged();
  pushUndo({ label: t("Task done"), undo: () => ipc.setTaskStatus(id, previous) });
  return {};
}

async function archiveCurrent(): Promise<ExResult> {
  const id = currentBlockId();
  if (!id) return { message: t("Open a block first."), error: true };
  await ipc.setArchived(id, true);
  notifyDataChanged();
  pushUndo({ label: t("Block archived"), undo: () => ipc.setArchived(id, false) });
  return {};
}

function setOption(args: string): ExResult {
  if (!args) {
    setSettingsOpen(true);
    return {};
  }
  const [option, value] = args.split("=").map((part) => part.trim());
  if (option === "theme" && (value === "dark" || value === "light" || value === "system")) {
    applyTheme(value);
    return {};
  }
  if (option === "sidebar" || option === "nosidebar") {
    setSidebarOpen(option === "sidebar");
    return {};
  }
  return {
    message: t("Unknown option: {option} (theme=dark|light|system, sidebar, nosidebar)", {
      option: args,
    }),
    error: true,
  };
}

export const EX_COMMANDS: ExCommand[] = [
  {
    names: ["edit", "e"],
    get usage() {
      return t(":e <title>");
    },
    get description() {
      return t("Open a block by title");
    },
    completesTitles: true,
    run: (args) =>
      args ? openByTitle(args, false) : { message: t("Usage: :e <title>"), error: true },
  },
  ...(
    [
      [["vsplit", "vs", "vnew"], ":vs [title]", "Split to the right (with this block)", "row"],
      [["split", "sp"], ":sp [title]", "Split below (with this block)", "column"],
    ] as const
  ).map(
    ([names, usage, description, direction]): ExCommand => ({
      names: [...names],
      get usage() {
        return t(usage);
      },
      get description() {
        return t(description);
      },
      completesTitles: true,
      run: async (args) => {
        if (!args) {
          updateLayout((current) => splitFocused(current, direction));
          return {};
        }
        const block = await findBlock(args);
        if (!block)
          return { message: t("No block is called “{title}”.", { title: args }), error: true };
        updateLayout((current) =>
          openInNewPane(current, { type: "block", id: block.id }, direction),
        );
        return {};
      },
    }),
  ),
  {
    names: ["quit", "q", "close", "clo", "wq", "x"],
    get usage() {
      return t(":q");
    },
    get description() {
      return t("Close the split");
    },
    run: () => {
      if (layout.panes.length <= 1) return { message: t("This is the last split.") };
      updateLayout(closeFocused);
      return {};
    },
  },
  {
    names: ["write", "w", "wa", "wall"],
    get usage() {
      return t(":w");
    },
    get description() {
      return t("Save (already automatic)");
    },
    run: () => ({ message: t("Everything is saved automatically.") }),
  },
  {
    names: ["new", "doc", "enew"],
    get usage() {
      return t(":new [title]");
    },
    get description() {
      return t("New doc");
    },
    run: (args) => createAndOpen("doc", args),
  },
  {
    names: ["task", "todo"],
    get usage() {
      return t(":task [title]");
    },
    get description() {
      return t("New task");
    },
    run: (args) => createAndOpen("task", args),
  },
  {
    names: ["done"],
    get usage() {
      return t(":done");
    },
    get description() {
      return t("Mark the open task as done");
    },
    run: setCurrentTaskDone,
  },
  {
    names: ["archive"],
    get usage() {
      return t(":archive");
    },
    get description() {
      return t("Archive the open block");
    },
    run: archiveCurrent,
  },
  {
    names: ["bprevious", "bp", "bN"],
    get usage() {
      return t(":bp");
    },
    get description() {
      return t("Back in the split");
    },
    run: () => {
      updateLayout(back);
      return {};
    },
  },
  {
    names: ["bnext", "bn"],
    get usage() {
      return t(":bn");
    },
    get description() {
      return t("Forward in the split");
    },
    run: () => {
      updateLayout(forward);
      return {};
    },
  },
  {
    names: ["find", "search", "grep"],
    get usage() {
      return t(":find");
    },
    get description() {
      return t("Open search");
    },
    run: () => {
      updateLayout((current) => navigate(current, { type: "module", module: "search" }));
      return {};
    },
  },
  {
    names: ["set", "se"],
    get usage() {
      return t(":set theme=dark | sidebar | nosidebar");
    },
    get description() {
      return t("Change a setting (alone: opens Settings)");
    },
    run: (args) => setOption(args),
  },
  {
    names: ["notifications", "notif"],
    get usage() {
      return t(":notif");
    },
    get description() {
      return t("Notifications");
    },
    run: () => {
      setNotificationsOpen(true);
      return {};
    },
  },
  {
    names: ["help", "h"],
    get usage() {
      return t(":help");
    },
    get description() {
      return t("All shortcuts");
    },
    run: () => {
      setHelpOpen(true);
      return {};
    },
  },
  {
    names: ["nohlsearch", "noh"],
    get usage() {
      return t(":noh");
    },
    get description() {
      return t("Nothing to clear (vim compatibility)");
    },
    run: () => ({}),
  },
];

export function findExCommand(name: string): ExCommand | undefined {
  return EX_COMMANDS.find((command) => command.names.includes(name));
}

export async function runEx(input: string): Promise<ExResult> {
  const parsed = parseEx(input);
  if (!parsed) return {};
  const command = findExCommand(parsed.name);
  if (!command) return { message: t("Not a command: {name}", { name: parsed.name }), error: true };
  try {
    return await command.run(parsed.args, parsed.bang);
  } catch (error) {
    console.error(`:${parsed.name} failed`, error);
    return { message: t("The command :{name} failed.", { name: parsed.name }), error: true };
  }
}

/** Tab completion: the command name, or a block title for commands that take one. */
export async function completeEx(input: string): Promise<string | null> {
  const parsed = parseEx(input);
  if (!parsed) return null;
  const hasArgs = /\s/.test(input.trim().replace(/^:/, ""));
  if (!hasArgs) {
    const match = EX_COMMANDS.flatMap((command) => command.names).find((name) =>
      name.startsWith(parsed.name),
    );
    return match ? `${match} ` : null;
  }
  const command = findExCommand(parsed.name);
  if (!command?.completesTitles || !parsed.args) return null;
  const block = await findBlock(parsed.args);
  return block ? `${parsed.name}${parsed.bang ? "!" : ""} ${block.title}` : null;
}
