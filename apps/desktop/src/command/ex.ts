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
  if (!block) return { message: `No block is called “${title}”.`, error: true };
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
  return { message: `${kind === "task" ? "Task" : "Doc"} created: ${title}` };
}

function currentBlockId(): string | null {
  const route = activeRoute();
  return route?.type === "block" ? route.id : null;
}

async function setCurrentTaskDone(): Promise<ExResult> {
  const id = currentBlockId();
  if (!id) return { message: "Open a task first.", error: true };
  const [summary] = await ipc.blockSummaries([id]);
  if (summary?.block.kind !== "task") return { message: "This block is not a task.", error: true };
  const previous = summary.status ?? "todo";
  await ipc.setTaskStatus(id, "done");
  notifyDataChanged();
  pushUndo({ label: "Task done", undo: () => ipc.setTaskStatus(id, previous) });
  return {};
}

async function archiveCurrent(): Promise<ExResult> {
  const id = currentBlockId();
  if (!id) return { message: "Open a block first.", error: true };
  await ipc.setArchived(id, true);
  notifyDataChanged();
  pushUndo({ label: "Block archived", undo: () => ipc.setArchived(id, false) });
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
    message: `Unknown option: ${args} (theme=dark|light|system, sidebar, nosidebar)`,
    error: true,
  };
}

export const EX_COMMANDS: ExCommand[] = [
  {
    names: ["edit", "e"],
    usage: ":e <titre>",
    description: "Open a block by title",
    completesTitles: true,
    run: (args) =>
      args ? openByTitle(args, false) : { message: "Usage: :e <title>", error: true },
  },
  ...(
    [
      [["vsplit", "vs", "vnew"], ":vs [title]", "Split to the right (with this block)", "row"],
      [["split", "sp"], ":sp [title]", "Split below (with this block)", "column"],
    ] as const
  ).map(
    ([names, usage, description, direction]): ExCommand => ({
      names: [...names],
      usage,
      description,
      completesTitles: true,
      run: async (args) => {
        if (!args) {
          updateLayout((current) => splitFocused(current, direction));
          return {};
        }
        const block = await findBlock(args);
        if (!block) return { message: `No block is called “${args}”.`, error: true };
        updateLayout((current) =>
          openInNewPane(current, { type: "block", id: block.id }, direction),
        );
        return {};
      },
    }),
  ),
  {
    names: ["quit", "q", "close", "clo", "wq", "x"],
    usage: ":q",
    description: "Close the split",
    run: () => {
      if (layout.panes.length <= 1) return { message: "This is the last split." };
      updateLayout(closeFocused);
      return {};
    },
  },
  {
    names: ["write", "w", "wa", "wall"],
    usage: ":w",
    description: "Save (already automatic)",
    run: () => ({ message: "Everything is saved automatically." }),
  },
  {
    names: ["new", "doc", "enew"],
    usage: ":new [titre]",
    description: "New doc",
    run: (args) => createAndOpen("doc", args),
  },
  {
    names: ["task", "todo"],
    usage: ":task [titre]",
    description: "New task",
    run: (args) => createAndOpen("task", args),
  },
  {
    names: ["done"],
    usage: ":done",
    description: "Mark the open task as done",
    run: setCurrentTaskDone,
  },
  {
    names: ["archive"],
    usage: ":archive",
    description: "Archive the open block",
    run: archiveCurrent,
  },
  {
    names: ["bprevious", "bp", "bN"],
    usage: ":bp",
    description: "Back in the split",
    run: () => {
      updateLayout(back);
      return {};
    },
  },
  {
    names: ["bnext", "bn"],
    usage: ":bn",
    description: "Forward in the split",
    run: () => {
      updateLayout(forward);
      return {};
    },
  },
  {
    names: ["find", "search", "grep"],
    usage: ":find",
    description: "Open search",
    run: () => {
      updateLayout((current) => navigate(current, { type: "module", module: "search" }));
      return {};
    },
  },
  {
    names: ["set", "se"],
    usage: ":set theme=dark | sidebar | nosidebar",
    description: "Change a setting (alone: opens Settings)",
    run: (args) => setOption(args),
  },
  {
    names: ["notifications", "notif"],
    usage: ":notif",
    description: "Notifications",
    run: () => {
      setNotificationsOpen(true);
      return {};
    },
  },
  {
    names: ["help", "h"],
    usage: ":help",
    description: "All shortcuts",
    run: () => {
      setHelpOpen(true);
      return {};
    },
  },
  {
    names: ["nohlsearch", "noh"],
    usage: ":noh",
    description: "Nothing to clear (vim compatibility)",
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
  if (!command) return { message: `Not a command: ${parsed.name}`, error: true };
  try {
    return await command.run(parsed.args, parsed.bang);
  } catch (error) {
    console.error(`:${parsed.name} failed`, error);
    return { message: `The command :${parsed.name} failed.`, error: true };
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
