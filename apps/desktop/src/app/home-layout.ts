export type CardId =
  | "today"
  | "mail"
  | "tasks"
  | "forges"
  | "activity"
  | "drive"
  | "agents"
  | "notes";

/** A card's cell box on the grid: `x`/`w` in columns, `y`/`h` in rows. */
export interface CardLayout {
  id: CardId;
  x: number;
  y: number;
  w: number;
  h: number;
  hidden: boolean;
}

export const COLUMNS = 6;
/** A row never gets thinner than this: a small window scrolls instead of squashing the cards. */
export const MIN_ROW_HEIGHT = 40;
/** Nor taller: a few short cards on a big screen stay cards instead of becoming slabs. */
export const MAX_ROW_HEIGHT = 96;
export const GAP = 16;
/** Below this grid width the cards stack in one column; matches `@min-[720px]` in the dashboard. */
export const WIDE_MIN = 720;

const STORAGE_KEY = "orbit.home.layout";
const VERSION = 2;

export const DEFAULT_LAYOUT: readonly CardLayout[] = [
  { id: "today", x: 0, y: 0, w: 2, h: 4, hidden: false },
  { id: "mail", x: 2, y: 0, w: 2, h: 4, hidden: false },
  { id: "tasks", x: 4, y: 0, w: 2, h: 4, hidden: false },
  { id: "forges", x: 0, y: 4, w: 2, h: 5, hidden: false },
  { id: "activity", x: 2, y: 4, w: 4, h: 9, hidden: false },
  { id: "drive", x: 0, y: 9, w: 2, h: 4, hidden: false },
  { id: "agents", x: 0, y: 13, w: 2, h: 4, hidden: false },
  { id: "notes", x: 2, y: 13, w: 4, h: 4, hidden: false },
];

const MIN_SIZE: Record<CardId, { w: number; h: number }> = {
  today: { w: 2, h: 3 },
  mail: { w: 2, h: 3 },
  tasks: { w: 2, h: 3 },
  forges: { w: 2, h: 3 },
  activity: { w: 2, h: 6 },
  drive: { w: 2, h: 3 },
  agents: { w: 2, h: 3 },
  notes: { w: 2, h: 3 },
};

export const cardHeight = (h: number, rowHeight: number): number => h * rowHeight + (h - 1) * GAP;

/** The row height at which `rows` rows and their gaps fill `available` pixels, within bounds. */
export function fitRowHeight(available: number, rows: number): number {
  if (rows <= 0) return MIN_ROW_HEIGHT;
  return clamp(Math.floor((available - (rows - 1) * GAP) / rows), MIN_ROW_HEIGHT, MAX_ROW_HEIGHT);
}

/** The bottom edge of the cards, in rows. */
export const rowsUsed = (cards: readonly CardLayout[]): number => bottom(cards);

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const whole = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isInteger(value) ? value : fallback;
const bottom = (cards: readonly CardLayout[]) =>
  Math.max(0, ...cards.map((card) => card.y + card.h));

/** Keeps a card on the grid and at least its minimum size. */
function keepOnGrid(card: CardLayout): CardLayout {
  const min = MIN_SIZE[card.id];
  const w = clamp(card.w, min.w, COLUMNS);
  return {
    ...card,
    w,
    h: Math.max(min.h, card.h),
    x: clamp(card.x, 0, COLUMNS - w),
    y: Math.max(0, card.y),
  };
}

const overlaps = (a: CardLayout, b: CardLayout) =>
  a.id !== b.id && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Settles cards top to bottom: one that overlaps a settled card goes below it, then each rises
 * into any empty rows above it. `first` wins a tie for the same row, so the card being dragged
 * takes the spot and the one already there moves down.
 */
export function compact(cards: readonly CardLayout[], first?: CardId): CardLayout[] {
  const order = [...cards].sort(
    (a, b) => a.y - b.y || Number(b.id === first) - Number(a.id === first) || a.x - b.x,
  );
  const settled: CardLayout[] = [];
  for (const card of order) {
    let next = { ...card };
    for (let blocker = settled.find((done) => overlaps(done, next)); blocker; ) {
      next = { ...next, y: blocker.y + blocker.h };
      blocker = settled.find((done) => overlaps(done, next));
    }
    while (next.y > 0 && !settled.some((done) => overlaps(done, { ...next, y: next.y - 1 }))) {
      next.y -= 1;
    }
    settled.push(next);
  }
  return cards.map((card) => settled.find((done) => done.id === card.id) ?? card);
}

export function moveCard(
  cards: readonly CardLayout[],
  id: CardId,
  x: number,
  y: number,
): CardLayout[] {
  return compact(
    cards.map((card) => (card.id === id ? keepOnGrid({ ...card, x, y }) : card)),
    id,
  );
}

/** Grows or shrinks from the top-left corner, which stays put. */
export function resizeCard(
  cards: readonly CardLayout[],
  id: CardId,
  w: number,
  h: number,
): CardLayout[] {
  return compact(
    cards.map((card) =>
      card.id === id ? keepOnGrid({ ...card, w: Math.min(w, COLUMNS - card.x), h }) : card,
    ),
    id,
  );
}

/**
 * Each card in turn at the topmost, then leftmost, spot it fits. Before the user arranges
 * anything, this lays out whichever cards are on screen with no hole where an app is off.
 */
export function pack(cards: readonly CardLayout[]): CardLayout[] {
  const packed: CardLayout[] = [];
  for (const card of cards) {
    let spot = { ...card, x: 0, y: 0 };
    while (packed.some((done) => overlaps(done, spot))) {
      spot =
        spot.x + spot.w < COLUMNS ? { ...spot, x: spot.x + 1 } : { ...spot, x: 0, y: spot.y + 1 };
    }
    packed.push(spot);
  }
  return packed;
}

/** Left to right, top to bottom: the order of the one-column fallback. */
export function readingOrder(cards: readonly CardLayout[]): CardLayout[] {
  return [...cards].sort((a, b) => a.y - b.y || a.x - b.x);
}

export function hideCard(layout: readonly CardLayout[], id: CardId): CardLayout[] {
  return layout.map((card) => (card.id === id ? { ...card, hidden: true } : card));
}

/** A card shown again comes back at the bottom, where it pushes nothing around. */
export function showCard(layout: readonly CardLayout[], id: CardId): CardLayout[] {
  const y = bottom(layout.filter((card) => !card.hidden));
  return layout.map((card) => (card.id === id ? { ...card, y, hidden: false } : card));
}

/** Writes the placed cards back; the others keep the spot they had. */
export function mergeCards(
  layout: readonly CardLayout[],
  placed: readonly CardLayout[],
): CardLayout[] {
  return layout.map((card) => placed.find((entry) => entry.id === card.id) ?? card);
}

const defaultCard = (id: unknown) => DEFAULT_LAYOUT.find((card) => card.id === id);

/** Version 1 kept an order and a width out of three columns: replay that flow on the grid. */
function fromVersion1(cards: unknown[]): CardLayout[] {
  const layout: CardLayout[] = [];
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const card of cards as { id?: unknown; width?: unknown; hidden?: unknown }[]) {
    const known = defaultCard(card?.id);
    if (!known || layout.some((entry) => entry.id === known.id)) continue;
    const width = card.width === 1 || card.width === 2 || card.width === 3 ? card.width : 1;
    const w = width * 2;
    if (x + w > COLUMNS) {
      x = 0;
      y += rowHeight;
      rowHeight = 0;
    }
    layout.push(keepOnGrid({ ...known, x, y, w, hidden: card.hidden === true }));
    x += w;
    rowHeight = Math.max(rowHeight, known.h);
  }
  return layout;
}

function fromVersion2(cards: unknown[]): CardLayout[] {
  const layout: CardLayout[] = [];
  for (const card of cards as Partial<Record<keyof CardLayout, unknown>>[]) {
    const known = defaultCard(card?.id);
    if (!known || layout.some((entry) => entry.id === known.id)) continue;
    layout.push(
      keepOnGrid({
        id: known.id,
        x: whole(card.x, known.x),
        y: whole(card.y, known.y),
        w: whole(card.w, known.w),
        h: whole(card.h, known.h),
        hidden: card.hidden === true,
      }),
    );
  }
  return layout;
}

/** The stored cards, unknown ones dropped, cards added since placed at the bottom. */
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
  if (!Array.isArray(cards)) return [...DEFAULT_LAYOUT];
  const layout =
    version === 1 ? fromVersion1(cards) : version === VERSION ? fromVersion2(cards) : null;
  if (!layout) return [...DEFAULT_LAYOUT];
  const missing = DEFAULT_LAYOUT.filter((entry) => !layout.some((card) => card.id === entry.id));
  const y = bottom(layout);
  return [...layout, ...missing.map((card) => ({ ...card, y: y + card.y }))];
}

/** `null`: the user hasn't arranged anything yet. */
export function loadLayout(): CardLayout[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === null ? null : parseLayout(raw);
  } catch (failure) {
    console.warn("couldn't read the Home layout", failure);
    return null;
  }
}

export function saveLayout(layout: readonly CardLayout[] | null): void {
  try {
    if (layout) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: VERSION, cards: layout }));
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch (failure) {
    console.warn("couldn't remember the Home layout", failure);
  }
}
