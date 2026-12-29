import { createMemo, For, type JSX, Show } from "solid-js";
import type { EventView } from "../bindings";
import { intlLocale, t } from "../i18n";
import { eventColor, eventTitle, localDay } from "./calendar";
import { videoProvider } from "./meetings";
import { clock } from "./time-groups";

const HOUR = 75;
/** Cards sit inside their hour band: a gap above and below keeps back-to-back events apart. */
const CARD_GAP_TOP = 2;
const CARD_GAP_BOTTOM = 3;
/** A short event still shows its colour bar and title: 30 px of card. */
const MIN_CARD = 30 + CARD_GAP_TOP + CARD_GAP_BOTTOM;
const weekday = (day: Date) =>
  new Intl.DateTimeFormat(intlLocale(), { weekday: "short" }).format(day);

/** Monday of the week containing `day`, local midnight. */
export function weekStart(day: Date): Date {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

/** ISO 8601 week number: the week with the year's first Thursday is week 1. */
export function isoWeek(day: Date): number {
  const thursday = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  thursday.setDate(thursday.getDate() + 3 - ((thursday.getDay() + 6) % 7));
  const firstThursday = new Date(thursday.getFullYear(), 0, 4);
  firstThursday.setDate(firstThursday.getDate() + 3 - ((firstThursday.getDay() + 6) % 7));
  return 1 + Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * 86_400_000));
}

/** Mirrors `WINDOW_BACK` / `WINDOW_AHEAD` in `src-tauri/src/calendar.rs`: nothing is synced outside. */
const SYNCED_DAYS_BACK = 7;
const SYNCED_DAYS_AHEAD = 60;

/** Whether the week starting at `start` overlaps the synced window around `now`. */
export function weekIsSynced(start: Date, now: Date): boolean {
  const day = 86_400_000;
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
  return (
    start.getTime() < now.getTime() + SYNCED_DAYS_AHEAD * day &&
    end.getTime() > now.getTime() - SYNCED_DAYS_BACK * day
  );
}

interface Placed {
  event: EventView;
  top: number;
  height: number;
  /** Which of the `columns` side-by-side columns the card takes. */
  column: number;
  columns: number;
}

/** Position on the 24-hour grid: the clock time, so 23- and 25-hour days (DST) still fit. */
const clockHours = (at: number) => {
  const time = new Date(at);
  return time.getHours() + time.getMinutes() / 60;
};

/** Shares the width between cards that would cover each other, by their drawn height. */
const sideBySide = (cards: Omit<Placed, "column" | "columns">[]): Placed[] => {
  const placed: Placed[] = [];
  let group: Placed[] = [];
  let ends: number[] = [];
  for (const card of cards.sort((a, b) => a.top - b.top || b.height - a.height)) {
    if (ends.every((end) => end <= card.top)) {
      group = [];
      ends = [];
    }
    const free = ends.findIndex((end) => end <= card.top);
    const column = free < 0 ? ends.length : free;
    ends[column] = card.top + card.height;
    group.push({ ...card, column, columns: 1 });
    placed.push(group[group.length - 1] as Placed);
    for (const member of group) member.columns = ends.length;
  }
  return placed;
};

/** Timed events of one day, positioned by their local start and end (clipped to the day). */
export function placeDay(events: readonly EventView[], day: Date): Placed[] {
  const dayStart = day.getTime();
  const dayEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
  const cards = events
    .filter((event) => !event.all_day && event.start && event.end)
    .map((event) => ({
      event,
      from: Math.max(new Date(event.start as string).getTime(), dayStart),
      to: Math.min(new Date(event.end as string).getTime(), dayEnd),
    }))
    .filter((entry) => entry.to > entry.from)
    .map((entry) => {
      const top = clockHours(entry.from);
      const bottom = entry.to === dayEnd ? 24 : clockHours(entry.to);
      return {
        event: entry.event,
        top: top * HOUR,
        height: Math.max((bottom - top) * HOUR, MIN_CARD),
      };
    });
  return sideBySide(cards);
}

/** A card's second line: where it happens, then who else is in it ("Meet · Maya, Sam"). */
export function eventMeta(event: EventView): string {
  const place = event.location || (event.meet ? videoProvider(event.meet) : null);
  const people = event.attendees
    .filter((person) => !person.is_self)
    .map((person) => (person.name ?? person.email).split(/[\s@]/)[0])
    .join(", ");
  return [place, people].filter(Boolean).join(" · ");
}

/** All-day events covering `day` (end date exclusive). */
function allDayOn(events: readonly EventView[], day: string): EventView[] {
  return events.filter(
    (event) =>
      event.all_day &&
      event.start_date &&
      event.end_date &&
      event.start_date <= day &&
      day < event.end_date,
  );
}

/** A week as seven columns of hours. Click an empty slot to create an event there. */
export function CalendarWeek(props: {
  events: readonly EventView[];
  start: Date;
  selectedKey: string | null;
  keyOf: (event: EventView) => string;
  onSelect: (event: EventView) => void;
  onOpen: (event: EventView) => void;
  onCreate: (day: string, time: string) => void;
}): JSX.Element {
  const days = createMemo(() =>
    Array.from({ length: 7 }, (_, index) => {
      const day = new Date(props.start);
      day.setDate(day.getDate() + index);
      return day;
    }),
  );
  const today = () => localDay(clock());
  const isToday = (day: Date) => localDay(day) === today();
  const todayColumn = () => days().findIndex(isToday);
  /** Minutes since midnight, for the line from today's column to the end of the week. */
  const nowMinutes = () => clock().getHours() * 60 + clock().getMinutes();
  let scroller: HTMLDivElement | undefined;
  queueMicrotask(() => {
    // The week opens on the current hour when it holds today, else on the working day.
    const hour = todayColumn() >= 0 ? Math.max(0, clock().getHours() - 1) : 8;
    if (scroller) scroller.scrollTop = HOUR * hour;
  });

  // A getter, so the spread props follow the selection.
  const selectable = (event: EventView) => ({
    "data-row-key": props.keyOf(event),
    get "aria-pressed"() {
      return props.selectedKey === props.keyOf(event);
    },
    title: eventTitle(event),
    onClick: (click: MouseEvent) => {
      click.stopPropagation();
      props.onSelect(event);
    },
    onDblClick: () => props.onOpen(event),
  });

  const allDayChip = (event: EventView) => (
    <button
      type="button"
      {...selectable(event)}
      class="flex h-[18px] min-w-0 items-center gap-1 rounded-key border border-border bg-elev-2 px-1.5 text-left text-meta leading-tight font-semibold hover:bg-hover aria-pressed:border-accent aria-pressed:bg-accent-soft"
      classList={{ "opacity-50 line-through": event.declined }}
    >
      <span
        aria-hidden="true"
        class="size-1.5 shrink-0 rounded-full"
        style={{ background: eventColor(event) }}
      />
      <span class="min-w-0 truncate">{eventTitle(event)}</span>
    </button>
  );

  const eventCard = (placed: Placed) => {
    const height = () => placed.height - CARD_GAP_TOP - CARD_GAP_BOTTOM;
    return (
      <button
        type="button"
        {...selectable(placed.event)}
        style={{
          top: `${placed.top + CARD_GAP_TOP}px`,
          height: `${height()}px`,
          left: `calc(4px + (100% - 8px) * ${placed.column / placed.columns} + 2px)`,
          width: `calc((100% - 8px) / ${placed.columns} - 4px)`,
        }}
        class="absolute flex flex-col overflow-hidden rounded-key border border-border bg-elev-2 px-2 pt-1 text-left text-meta leading-tight hover:bg-hover aria-pressed:border-[1.5px] aria-pressed:border-accent aria-pressed:bg-accent-soft"
        classList={{ "opacity-50 line-through": placed.event.declined }}
      >
        <span
          aria-hidden="true"
          class="mb-[3px] h-0.5 w-3.5 shrink-0 rounded-full"
          style={{ background: eventColor(placed.event) }}
        />
        <span
          class="min-w-0 text-row leading-tight font-semibold"
          classList={{ truncate: height() < 50, "line-clamp-2 break-words": height() >= 50 }}
        >
          {eventTitle(placed.event)}
        </span>
        <Show when={height() >= 50 && eventMeta(placed.event)}>
          {(meta) => <span class="mt-0.5 truncate text-muted">{meta()}</span>}
        </Show>
      </button>
    );
  };

  return (
    <section
      data-week
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the week takes the keys (j/k, ←/→, Enter) like the agenda list.
      tabIndex={0}
      aria-label={t("Week")}
      class="flex min-h-0 flex-1 flex-col outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
    >
      <div class="grid grid-cols-[3.25rem_repeat(7,1fr)] border-b border-border text-meta">
        <span />
        <For each={days()}>
          {(day) => (
            <div
              class="flex min-w-0 flex-col gap-0.5 px-1.5 pt-1.5 pb-1"
              classList={{ "bg-accent-soft/60": isToday(day) }}
            >
              <span
                aria-current={isToday(day) ? "date" : undefined}
                class="flex flex-col items-center gap-0.5 pb-1"
              >
                <span
                  class="text-meta font-medium"
                  classList={{ "text-accent": isToday(day), "text-muted": !isToday(day) }}
                >
                  {weekday(day)}
                </span>
                <span
                  class="flex size-6 items-center justify-center rounded-full text-row font-semibold tabular-nums"
                  classList={{ "bg-accent text-accent-contrast": isToday(day) }}
                >
                  {day.getDate()}
                </span>
              </span>
              <For each={allDayOn(props.events, localDay(day))}>{allDayChip}</For>
            </div>
          )}
        </For>
      </div>
      <div ref={scroller} class="min-h-0 flex-1 overflow-y-auto">
        <div
          class="relative grid grid-cols-[3.25rem_repeat(7,1fr)]"
          style={{ height: `${HOUR * 24}px` }}
        >
          <div class="relative">
            <For each={Array.from({ length: 24 }, (_, hour) => hour)}>
              {(hour) => (
                <span
                  class="absolute left-2 font-mono text-[0.625rem] text-muted"
                  style={{ top: `${hour * HOUR + 4}px` }}
                >
                  {`${hour}:00`}
                </span>
              )}
            </For>
          </div>
          <For each={days()}>
            {(day, index) => (
              // biome-ignore lint/a11y/noStaticElementInteractions: a mouse shortcut; keyboard users create with `c`.
              // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard users create with `c` from the agenda.
              <div
                class="relative border-border bg-[repeating-linear-gradient(to_bottom,var(--border)_0,var(--border)_1px,transparent_1px,transparent_75px)]"
                classList={{ "border-l": index() > 0, "bg-accent-soft/60": isToday(day) }}
                onClick={(click) => {
                  const offset = click.offsetY;
                  const minutes = Math.floor((offset / HOUR) * 2) * 30;
                  const time = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
                  props.onCreate(localDay(day), time);
                }}
              >
                <For each={placeDay(props.events, day)}>{eventCard}</For>
              </div>
            )}
          </For>
          <Show when={todayColumn() >= 0}>
            <div
              role="presentation"
              data-now-line
              class="pointer-events-none absolute right-0 z-10 h-0.5 bg-danger"
              style={{
                top: `${(nowMinutes() / 60) * HOUR}px`,
                left: `calc(3.25rem + (100% - 3.25rem) * ${todayColumn()} / 7)`,
              }}
            >
              <span class="absolute -top-[4px] -left-[5px] size-2.5 rounded-full bg-danger" />
            </div>
          </Show>
        </div>
      </div>
    </section>
  );
}
