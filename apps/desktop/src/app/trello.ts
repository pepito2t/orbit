import { createSignal } from "solid-js";
import {
  commands,
  type KanbanBoard_Serialize,
  type KanbanCard_Serialize,
  type KanbanChecklist,
  type KanbanContent_Serialize,
  type TrelloAccount_Serialize as TrelloAccount,
} from "../bindings";
import { t } from "../i18n";
import { settingAt } from "../settings/settings-file";
import { navigate } from "./layout";
import { setOpenedApp, setSettingsOpen, showError, showToast, updateLayout } from "./state";
import { formatDue } from "./tasks";

const BOARD_KEY = "orbit.tasks.board";

/** A board as Tasks remembers it: the same board seen by two accounts is two boards. */
export const boardKey = (account: string | null, board: string): string =>
  `${account ?? ""}/${board}`;

/**
 * The Trello board Tasks shows (a {@link boardKey}); `null` until one is picked (Tasks then
 * shows the first).
 */
const [taskBoard, setTaskBoardSignal] = createSignal<string | null>(
  localStorage.getItem(BOARD_KEY),
);

export { taskBoard };

export function setTaskBoard(account: string | null, board: string): void {
  const key = boardKey(account, board);
  setTaskBoardSignal(key);
  localStorage.setItem(BOARD_KEY, key);
}

/**
 * The board `key` names; a key saved before several accounts (a bare id), or whose account got
 * its id since, finds its board by id.
 */
export function findBoard(
  boards: readonly KanbanBoard_Serialize[],
  key: string | null,
): KanbanBoard_Serialize | undefined {
  if (!key) return undefined;
  const id = key.slice(key.lastIndexOf("/") + 1);
  return (
    boards.find((board) => boardKey(board.account, board.id) === key) ??
    boards.find((board) => board.id === id)
  );
}

/** The connected accounts and their boards; `null` while no account is connected. */
export async function loadTrello(): Promise<{
  accounts: TrelloAccount[];
  boards: KanbanBoard_Serialize[];
} | null> {
  const status = await commands.trelloStatus();
  if (status.accounts.length === 0) return null;
  return { accounts: status.accounts, boards: await commands.trelloBoards() };
}

/** A card to open in its dialog once its board is on screen. */
const [cardToOpen, setCardToOpen] = createSignal<{ board: string; card: string } | null>(null);

export { cardToOpen, setCardToOpen };

/** Shows `card` of `board` in Tasks, its dialog open. */
export function openTrelloCard(account: string, board: string, card: string): void {
  setTaskBoard(account, board);
  setCardToOpen({ board, card });
  updateLayout((current) => navigate(current, { type: "module", module: "tasks" }));
}

export function openTrelloSettings(): void {
  setOpenedApp("trello");
  setSettingsOpen(true);
}

export interface DefaultList {
  /** The board's account; `null` when chosen before several accounts. */
  account: string | null;
  board: string;
  list: string;
}

/** Where new cards go, `trello.defaultList` in settings.json (ADR 0071). */
export function defaultList(): DefaultList | null {
  const value = settingAt("trello.defaultList");
  if (typeof value !== "object" || value === null) return null;
  const { account, board, list } = value as Record<string, unknown>;
  return typeof board === "string" && typeof list === "string" && board && list
    ? { account: typeof account === "string" ? account : null, board, list }
    : null;
}

/** The account of `target`'s board: the saved one, else the account that lists the board. */
export async function defaultListAccount(target: DefaultList): Promise<string | null> {
  if (target.account !== null) return target.account;
  const boards = await commands.trelloBoards();
  return boards.find((board) => board.id === target.board)?.account ?? null;
}

function askForDefaultList(): void {
  showToast(t("Choose the Trello list new cards go to."), "info", {
    actions: [{ label: t("Choose a list"), run: openTrelloSettings, primary: true }],
  });
}

/**
 * Adds a card to the default list, then offers to open it; `false` when no card was made (no
 * default list, or Trello refused).
 */
export async function createCard(
  title: string,
  description: string | null = null,
): Promise<boolean> {
  const target = defaultList();
  if (!target) {
    askForDefaultList();
    return false;
  }
  try {
    const account = await defaultListAccount(target);
    if (account === null) {
      askForDefaultList();
      return false;
    }
    const board = await commands.trelloBoard(account, target.board, false);
    const list = board.columns.find((column) => column.id === target.list);
    if (!list) {
      askForDefaultList();
      return false;
    }
    const card = await commands.trelloCreateCard(
      account,
      target.board,
      target.list,
      title,
      description,
    );
    showToast(t("Card created in {list}", { list: list.name }), "success", {
      actions: [{ label: t("Open"), run: () => openTrelloCard(account, target.board, card.id) }],
      closeAfterMs: 6000,
    });
    return true;
  } catch (failure) {
    showError(failure, t("Couldn't add the card."));
    return false;
  }
}

const [trelloVersion, setTrelloVersion] = createSignal(0);

export { trelloVersion };
/** The connection changed: status and boards are read again. */
export const bumpTrello = (): void => {
  setTrelloVersion((version) => version + 1);
};

/** Trello's label colour names drawn in the muted token of their hue (ADR 0054). */
const LABEL_TOKENS: Record<string, string> = {
  red: "var(--danger)",
  orange: "var(--kind-forge)",
  yellow: "var(--kind-task)",
  green: "var(--kind-file)",
  lime: "var(--kind-file)",
  sky: "var(--kind-doc)",
  blue: "var(--kind-mail)",
  purple: "var(--kind-agent)",
  pink: "var(--kind-person)",
};

export function labelColor(color: string | null): string {
  return LABEL_TOKENS[(color ?? "").replace(/_(light|dark)$/, "")] ?? "var(--text-muted)";
}

/**
 * Boards grouped under their workspace's name, boards alphabetical: personal boards first, then
 * workspaces by name, then boards of workspaces the user is not a member of (no name to show).
 */
export function boardsByWorkspace(
  boards: readonly KanbanBoard_Serialize[],
): { label: string; boards: KanbanBoard_Serialize[] }[] {
  const rank = (board: KanbanBoard_Serialize) =>
    board.workspace_id === null ? 0 : board.workspace === null ? 2 : 1;
  const groups = new Map<
    string,
    { rank: number; label: string; boards: KanbanBoard_Serialize[] }
  >();
  for (const board of [...boards].sort((a, b) => a.name.localeCompare(b.name))) {
    const order = rank(board);
    const key = order === 1 ? `w:${board.workspace_id}` : `r:${order}`;
    const label =
      order === 0
        ? t("Personal boards")
        : order === 2
          ? t("Other workspaces")
          : (board.workspace ?? "");
    const group = groups.get(key) ?? { rank: order, label, boards: [] };
    group.boards.push(board);
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label))
    .map(({ label, boards: entries }) => ({ label, boards: entries }));
}

export interface AccountBoards {
  /** `null` with a single account: its header is not shown. */
  account: TrelloAccount | null;
  groups: { label: string; boards: KanbanBoard_Serialize[] }[];
}

/**
 * Boards under their account, in the order accounts were connected, then by workspace; with a
 * single account there is one section without a header.
 */
export function boardsByAccount(
  accounts: readonly TrelloAccount[],
  boards: readonly KanbanBoard_Serialize[],
): AccountBoards[] {
  if (accounts.length < 2) return [{ account: null, groups: boardsByWorkspace(boards) }];
  return accounts.map((account) => ({
    account,
    groups: boardsByWorkspace(boards.filter((board) => board.account === account.id)),
  }));
}

/** How an account reads in a list: its full name, or its username. */
export const accountName = (account: TrelloAccount): string => account.name || account.username;

/** A Trello due time as a short local date, overdue unless already complete. */
export function formatCardDue(card: KanbanCard_Serialize, today = new Date()) {
  const at = new Date(card.due ?? "");
  const day = `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}`;
  const due = formatDue(day, today);
  return { label: due.label, overdue: due.overdue && !card.due_complete };
}

/**
 * The board after `card` moves to `index` among `column`'s other cards, and those cards'
 * positions (for the `pos` Trello stores); `null` when the card is unknown.
 */
export function moveCard(
  content: KanbanContent_Serialize,
  cardId: string,
  column: string,
  index: number,
): { content: KanbanContent_Serialize; positions: (number | null)[] } | null {
  const card = content.cards.find((entry) => entry.id === cardId);
  if (!card) return null;
  const rest = content.cards.filter((entry) => entry.id !== cardId);
  const others = rest.filter((entry) => entry.column_id === column);
  const next = others[index];
  const last = others.at(-1);
  const at = next ? rest.indexOf(next) : last ? rest.indexOf(last) + 1 : rest.length;
  const cards = [...rest.slice(0, at), { ...card, column_id: column }, ...rest.slice(at)];
  return { content: { ...content, cards }, positions: others.map((entry) => entry.pos) };
}

/** The board with `card` updated in place, or at the bottom of its new column if it moved. */
export function replaceCard(
  content: KanbanContent_Serialize,
  card: KanbanCard_Serialize,
): KanbanContent_Serialize {
  const old = content.cards.find((entry) => entry.id === card.id);
  if (!old) return content;
  const cards =
    old.column_id === card.column_id
      ? content.cards.map((entry) => (entry.id === card.id ? card : entry))
      : [...content.cards.filter((entry) => entry.id !== card.id), card];
  return { ...content, cards };
}

/** Checked and total items over `checklists`, as a card's badge counts them. */
export function checklistCount(checklists: readonly KanbanChecklist[]): [number, number] | null {
  const items = checklists.flatMap((checklist) => checklist.items);
  return items.length > 0 ? [items.filter((item) => item.checked).length, items.length] : null;
}

/** The local `YYYY-MM-DD` of a due time, for a date field. */
export function dueDay(due: string | null): string {
  if (!due) return "";
  const at = new Date(due);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/** A due time on `day`, keeping the time of day of `previous` (noon without one); "" removes it. */
export function dueOn(day: string, previous: string | null): string {
  if (!day) return "";
  const [year, month, date] = day.split("-").map(Number);
  const at = previous ? new Date(previous) : new Date(2000, 0, 1, 12);
  at.setFullYear(year ?? 2000, (month ?? 1) - 1, date ?? 1);
  return at.toISOString();
}

/** The workspaces the user's boards are in, alphabetical, for creating a board in one. */
export function workspacesOf(
  boards: readonly KanbanBoard_Serialize[],
): { id: string; name: string }[] {
  const found = new Map<string, string>();
  for (const board of boards) {
    if (board.workspace_id && board.workspace) found.set(board.workspace_id, board.workspace);
  }
  return [...found]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
