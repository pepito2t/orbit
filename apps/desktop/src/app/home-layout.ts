export type CardId =
  | "today"
  | "due"
  | "mail"
  | "forges"
  | "activity"
  | "drive"
  | "agents"
  | "notes";

/** Two stacks, a narrow one and a wide one, each read top to bottom. */
export interface HomeLayout {
  left: CardId[];
  right: CardId[];
  hidden: CardId[];
}

export type Column = "left" | "right";

const STORAGE_KEY = "orbit.home.layout";
const VERSION = 3;

/** The designed Home: agenda, due cards and files on the left; mail and the feed on the right. */
export const DEFAULT_LAYOUT: Readonly<HomeLayout> = {
  left: ["today", "due", "drive", "forges", "agents", "notes"],
  right: ["mail", "activity"],
  hidden: ["forges", "agents", "notes"],
};

/** A saved layout's retired tasks card (ADR 0071) is dropped like any unknown id. */
const CARD_IDS = [...DEFAULT_LAYOUT.left, ...DEFAULT_LAYOUT.right];
const isCard = (value: unknown): value is CardId => CARD_IDS.includes(value as CardId);

export const columnOf = (layout: HomeLayout, id: CardId): Column =>
  layout.left.includes(id) ? "left" : "right";

/** Swaps a card with the next card on screen above (`-1`) or below (`1`) it in its column. */
export function moveCard(
  layout: HomeLayout,
  id: CardId,
  step: -1 | 1,
  onScreen: (id: CardId) => boolean,
): HomeLayout {
  const column = columnOf(layout, id);
  const cards = [...layout[column]];
  const from = cards.indexOf(id);
  let to = from + step;
  while (to >= 0 && to < cards.length && !onScreen(cards[to] as CardId)) to += step;
  if (to < 0 || to >= cards.length) return layout;
  cards.splice(from, 1);
  cards.splice(to, 0, id);
  return { ...layout, [column]: cards };
}

/** Moves a card to the bottom of the other column, above the feed, which fills what's left. */
export function switchColumn(layout: HomeLayout, id: CardId): HomeLayout {
  const from = columnOf(layout, id);
  const to: Column = from === "left" ? "right" : "left";
  const target = [...layout[to]];
  const feed = target.indexOf("activity");
  target.splice(feed === -1 ? target.length : feed, 0, id);
  return { ...layout, [from]: layout[from].filter((card) => card !== id), [to]: target };
}

export const hideCard = (layout: HomeLayout, id: CardId): HomeLayout => ({
  ...layout,
  hidden: [...layout.hidden.filter((card) => card !== id), id],
});

/** A card shown again comes back where it was. */
export const showCard = (layout: HomeLayout, id: CardId): HomeLayout => ({
  ...layout,
  hidden: layout.hidden.filter((card) => card !== id),
});

const uniqueCards = (value: unknown): CardId[] =>
  Array.isArray(value) ? [...new Set(value.filter(isCard))] : [];

const defaultLayout = (): HomeLayout => ({
  left: [...DEFAULT_LAYOUT.left],
  right: [...DEFAULT_LAYOUT.right],
  hidden: [...DEFAULT_LAYOUT.hidden],
});

function fromVersion3(stored: Record<string, unknown>): HomeLayout {
  const left = uniqueCards(stored.left);
  const right = uniqueCards(stored.right).filter((id) => !left.includes(id));
  const layout: HomeLayout = { left, right, hidden: uniqueCards(stored.hidden) };
  // Cards added to Orbit since the layout was saved join their designed column, under the card
  // they follow by design.
  for (const column of ["left", "right"] as const) {
    for (const id of DEFAULT_LAYOUT[column]) {
      if (left.includes(id) || right.includes(id)) continue;
      const designed = DEFAULT_LAYOUT[column];
      const after = layout[column].indexOf(designed[designed.indexOf(id) - 1] as CardId);
      if (after === -1) layout[column].push(id);
      else layout[column].splice(after + 1, 0, id);
      if (DEFAULT_LAYOUT.hidden.includes(id)) layout.hidden.push(id);
    }
  }
  return layout;
}

/**
 * Versions 1 and 2 placed cards on a free grid, which the two-column Home replaced: the designed
 * order comes first, and only which cards the user hid or kept carries over.
 */
function fromGrid(cards: unknown[]): HomeLayout {
  const saved = new Map<CardId, boolean>();
  for (const card of cards as { id?: unknown; hidden?: unknown }[]) {
    if (isCard(card?.id) && !saved.has(card.id)) saved.set(card.id, card.hidden === true);
  }
  return {
    ...defaultLayout(),
    hidden: CARD_IDS.filter((id) => saved.get(id) ?? DEFAULT_LAYOUT.hidden.includes(id)),
  };
}

export function parseLayout(raw: string | null): HomeLayout {
  let stored: unknown;
  try {
    stored = JSON.parse(raw ?? "null");
  } catch {
    // A hand-edited value: start over from the default.
    return defaultLayout();
  }
  if (typeof stored !== "object" || stored === null) return defaultLayout();
  const record = stored as Record<string, unknown>;
  if (record.version === VERSION) return fromVersion3(record);
  if ((record.version === 1 || record.version === 2) && Array.isArray(record.cards)) {
    return fromGrid(record.cards);
  }
  return defaultLayout();
}

/** `null`: the user hasn't arranged anything yet. */
export function loadLayout(): HomeLayout | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === null ? null : parseLayout(raw);
  } catch (failure) {
    console.warn("couldn't read the Home layout", failure);
    return null;
  }
}

export function saveLayout(layout: HomeLayout | null): void {
  try {
    if (layout) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: VERSION, ...layout }));
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch (failure) {
    console.warn("couldn't remember the Home layout", failure);
  }
}
