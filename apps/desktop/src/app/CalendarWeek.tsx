import { createMemo, For, type JSX, Show } from "solid-js";
import type { EventView } from "../bindings";
import { intlLocale, t } from "../i18n";
import { eventColor, eventTitle, localDay, localTime } from "./calendar";

const HOUR = 44;
const dayName = (day: Date) =>
  new Intl.DateTimeFormat(intlLocale(), { weekday: "short", day: "numeric" }).format(day);

/** Monday of the week containing `day`, local midnight. */
export function weekStart(day: Date): Date {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

/** Mirrors `WINDOW_BACK` / `WINDOW_AHEAD` in `src-tauri/src/calendar.rs`: nothing is synced outside. */
const SYNCED_DAYS_BACK = 7;
export const SYNCED_DAYS_AHEAD = 60;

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
}

/** Position on the 24-hour grid: the clock time, so 23- and 25-hour days (DST) still fit. */
const clockHours = (at: number) => {
  const time = new Date(at);
  return time.getHours() + time.getMinutes() / 60;
};

// shortcut: overlapping events are drawn over each other; split them into columns if it gets crowded.
/** Timed events of one day, positioned by their local start and end (clipped to the day). */
export function placeDay(events: readonly EventView[], day: Date): Placed[] {
  const dayStart = day.getTime();
  const dayEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
  return events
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
      return { event: entry.event, top: top * HOUR, height: Math.max((bottom - top) * HOUR, 18) };
    });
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
  const today = localDay(new Date());
  let scroller: HTMLDivElement | undefined;
  queueMicrotask(() => {
    if (scroller) scroller.scrollTop = HOUR * 7;
  });

  const eventButton = (event: EventView, style: JSX.CSSProperties, compact: boolean) => (
    <button
      type="button"
      data-row-key={props.keyOf(event)}
      aria-pressed={props.selectedKey === props.keyOf(event)}
      onClick={(click) => {
        click.stopPropagation();
        props.onSelect(event);
      }}
      onDblClick={() => props.onOpen(event)}
      title={eventTitle(event)}
      style={{ ...style, "border-color": eventColor(event) }}
      class="overflow-hidden rounded border-l-4 bg-elev-2 px-1.5 text-left text-xs leading-tight aria-pressed:ring-2 aria-pressed:ring-accent"
      classList={{ "opacity-50 line-through": event.declined }}
    >
      <span class="font-medium">{eventTitle(event)}</span>
      <Show when={!compact && event.start}>
        {(start) => <span class="block text-muted">{localTime(new Date(start()))}</span>}
      </Show>
    </button>
  );

  return (
    <section
      data-week
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the week takes the keys (j/k, ←/→, Enter) like the agenda list.
      tabIndex={0}
      aria-label={t("Week")}
      class="flex min-h-0 flex-1 flex-col outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
    >
      <div class="grid grid-cols-[3rem_repeat(7,1fr)] border-b border-border text-xs">
        <span />
        <For each={days()}>
          {(day) => (
            <div class="flex min-w-0 flex-col gap-0.5 border-l border-border p-1">
              <span classList={{ "font-semibold text-accent": localDay(day) === today }}>
                {dayName(day)}
              </span>
              <For each={allDayOn(props.events, localDay(day))}>
                {(event) => eventButton(event, { height: "18px" }, true)}
              </For>
            </div>
          )}
        </For>
      </div>
      <div ref={scroller} class="min-h-0 flex-1 overflow-y-auto">
        <div class="grid grid-cols-[3rem_repeat(7,1fr)]" style={{ height: `${HOUR * 24}px` }}>
          <div class="relative">
            <For each={Array.from({ length: 24 }, (_, hour) => hour)}>
              {(hour) => (
                <span
                  class="absolute right-1 text-[0.625rem] text-muted"
                  style={{ top: `${hour * HOUR - 6}px` }}
                >
                  {hour === 0 ? "" : `${hour}:00`}
                </span>
              )}
            </For>
          </div>
          <For each={days()}>
            {(day) => (
              // biome-ignore lint/a11y/noStaticElementInteractions: a mouse shortcut; keyboard users create with `c`.
              // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard users create with `c` from the agenda.
              <div
                class="relative border-l border-border bg-[repeating-linear-gradient(to_bottom,transparent_0,transparent_43px,var(--border)_43px,var(--border)_44px)]"
                onClick={(click) => {
                  const offset = click.offsetY;
                  const minutes = Math.floor((offset / HOUR) * 2) * 30;
                  const time = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
                  props.onCreate(localDay(day), time);
                }}
              >
                <For each={placeDay(props.events, day)}>
                  {(placed) =>
                    eventButton(
                      placed.event,
                      {
                        position: "absolute",
                        top: `${placed.top}px`,
                        height: `${placed.height}px`,
                        left: "2px",
                        right: "2px",
                      },
                      placed.height < 34,
                    )
                  }
                </For>
              </div>
            )}
          </For>
        </div>
      </div>
    </section>
  );
}
