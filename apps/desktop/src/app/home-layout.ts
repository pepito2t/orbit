export type CardId =
  | "today"
  | "mail"
  | "tasks"
  | "forges"
  | "activity"
  | "drive"
  | "agents"
  | "notes";
export type CardWidth = 1 | 2 | 3;

export interface CardLayout {
  id: CardId;
  width: CardWidth;
  hidden: boolean;
}

const STORAGE_KEY = "orbit.home.layout";
const VERSION = 1;

/** Reading order; at three columns: Today, Important, Tasks / Forges, Activity / the rest. */
export const DEFAULT_LAYOUT: readonly CardLayout[] = [
  { id: "today", width: 1, hidden: false },
  { id: "mail", width: 1, hidden: false },
  { id: "tasks", width: 1, hidden: false },
  { id: "forges", width: 1, hidden: false },
  { id: "activity", width: 2, hidden: false },
  { id: "drive", width: 1, hidden: false },
  { id: "agents", width: 1, hidden: false },
  { id: "notes", width: 1, hidden: false },
];

const isWidth = (value: unknown): value is CardWidth => value === 1 || value === 2 || value === 3;

/** Stored cards in their order, unknown ones dropped, cards added since appended. */
export function parseLayout(raw: string | null): CardLayout[] {
  let stored: unknown;
  try {
    stored = JSON.parse(raw ?? "null");
  } catch {
    // A hand-edited value: start over from the default.
    return [...DEFAULT_LAYOUT];
  }
  if (typeof stored !== "object" || stored === null) return [...DEFAULT_LAYOUT];
  const { version, cards } = stored as { version?: unknown; cards?: unknown };
  if (version !== VERSION || !Array.isArray(cards)) return [...DEFAULT_LAYOUT];
  const layout: CardLayout[] = [];
  for (const card of cards as Partial<CardLayout>[]) {
    const known = DEFAULT_LAYOUT.find((entry) => entry.id === card?.id);
    if (!known || layout.some((entry) => entry.id === known.id)) continue;
    layout.push({
      id: known.id,
      width: isWidth(card.width) ? card.width : known.width,
      hidden: card.hidden === true,
    });
  }
  const missing = DEFAULT_LAYOUT.filter((entry) => !layout.some((card) => card.id === entry.id));
  return [...layout, ...missing];
}

export function loadLayout(): CardLayout[] {
  try {
    return parseLayout(localStorage.getItem(STORAGE_KEY));
  } catch (failure) {
    console.warn("couldn't read the Home layout", failure);
    return [...DEFAULT_LAYOUT];
  }
}

export function saveLayout(layout: readonly CardLayout[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: VERSION, cards: layout }));
  } catch (failure) {
    console.warn("couldn't remember the Home layout", failure);
  }
}

export function updateCard(
  layout: readonly CardLayout[],
  id: CardId,
  change: Partial<Omit<CardLayout, "id">>,
): CardLayout[] {
  return layout.map((card) => (card.id === id ? { ...card, ...change } : card));
}

/** Swaps a card with its neighbour among the shown ones, so a move is never a no-op. */
export function moveCard(
  layout: readonly CardLayout[],
  id: CardId,
  direction: -1 | 1,
  shown: (id: CardId) => boolean,
): CardLayout[] {
  const from = layout.findIndex((card) => card.id === id);
  let to = from + direction;
  while (to >= 0 && to < layout.length && !shown((layout[to] as CardLayout).id)) to += direction;
  const neighbour = layout[to];
  const card = layout[from];
  if (from === -1 || !card || !neighbour) return [...layout];
  const next = [...layout];
  next[from] = neighbour;
  next[to] = card;
  return next;
}

/**
 * Where a dragged card lands: before or after the card under the pointer. Computed on the order
 * without the dragged card, so the answer doesn't change as the cards shift around the pointer.
 */
export function dropCard(
  layout: readonly CardLayout[],
  id: CardId,
  over: CardId,
  after: boolean,
): CardLayout[] {
  const card = layout.find((entry) => entry.id === id);
  if (!card || id === over) return [...layout];
  const rest = layout.filter((entry) => entry.id !== id);
  const target = rest.findIndex((entry) => entry.id === over);
  if (target === -1) return [...layout];
  rest.splice(after ? target + 1 : target, 0, card);
  return rest;
}

/** Past the diagonal from the top-left corner: the right half side by side, the lower half stacked. */
export function isAfter(rect: DOMRect, x: number, y: number): boolean {
  return (x - rect.left) / rect.width + (y - rect.top) / rect.height > 1;
}
