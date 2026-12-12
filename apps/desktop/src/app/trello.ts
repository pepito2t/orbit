import { createSignal } from "solid-js";
import type {
  KanbanBoard_Serialize,
  KanbanCard_Serialize,
  KanbanContent_Serialize,
} from "../bindings";
import { formatDue } from "./tasks";

const BOARD_KEY = "orbit.tasks.board";

/** The board the kanban shows: `null` for Orbit's own tasks, else a Trello board id. */
const [taskBoard, setTaskBoardSignal] = createSignal<string | null>(
  localStorage.getItem(BOARD_KEY),
);

export { taskBoard };

export function setTaskBoard(board: string | null): void {
  setTaskBoardSignal(board);
  if (board === null) localStorage.removeItem(BOARD_KEY);
  else localStorage.setItem(BOARD_KEY, board);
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

/** Boards grouped by workspace, personal boards first, both alphabetical. */
export function boardsByWorkspace(
  boards: readonly KanbanBoard_Serialize[],
): { workspace: string | null; boards: KanbanBoard_Serialize[] }[] {
  const groups = new Map<string | null, KanbanBoard_Serialize[]>();
  const sorted = [...boards].sort((a, b) => a.name.localeCompare(b.name));
  for (const board of sorted) {
    groups.set(board.workspace, [...(groups.get(board.workspace) ?? []), board]);
  }
  return [...groups]
    .sort(([a], [b]) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)))
    .map(([workspace, entries]) => ({ workspace, boards: entries }));
}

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
