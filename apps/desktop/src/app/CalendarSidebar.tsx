import Check from "lucide-solid/icons/check";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import ChevronRight from "lucide-solid/icons/chevron-right";
import MailQuestion from "lucide-solid/icons/mail-question-mark";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import { type CalendarAccountView, type CalendarView, commands } from "../bindings";
import { intlLocale, t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { KeyPill } from "../ui/KeyHints";
import { List } from "../ui/List";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { weekIsSynced, weekStart } from "./CalendarWeek";
import {
  addDays,
  addMonths,
  busyDays,
  calendarAccount,
  invitationsOnly,
  localDay,
  monthGrid,
  parseDay,
  pickDay,
  pickedDay,
  setCalendarAccount,
  setInvitationsOnly,
} from "./calendar";
import { focusPaneElement, setSidebarOpen, showError, showToast } from "./state";

/** Labels of the sidebar's two parts: `b` focuses the calendars, `d` the mini month. */
export const CALENDAR_LIST_LABEL = "Calendars";
export const MINI_MONTH_LABEL = "Go to a date";

const COLLAPSED_KEY = "orbit.calendar.collapsed";

type Entry =
  | { kind: "invitations"; key: string; count: number }
  | { kind: "account"; key: string; account: CalendarAccountView; collapsed: boolean }
  | { kind: "calendar"; key: string; calendar: CalendarView };

const [focusWanted, setFocusWanted] = createSignal<string | null>(null);

/** Opens the sidebar if needed and puts the keyboard in one of its parts, once it has loaded. */
export function focusCalendarSidebar(label: string): void {
  setSidebarOpen(true);
  setFocusWanted(label);
}

function readCollapsed(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

const changeFailed = (failure: unknown) => showError(failure, t("Couldn't change this calendar."));

function toggleShown(calendar: CalendarView): void {
  commands
    .setCalendarShown(calendar.id, !calendar.selected)
    .then(notifyDataChanged)
    .catch(changeFailed);
}

/** `null` shows every calendar again. */
function showOnly(id: string | null): void {
  commands.showOnlyCalendar(id).then(notifyDataChanged).catch(changeFailed);
}

/**
 * The Calendar sidebar: a mini month to jump to a day, then the calendars by account, each
 * with a checkbox in its own color.
 */
export function CalendarSidebar(): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.calendarAccounts());
  const [calendars] = createResource(dataVersion, () => commands.calendars(null));
  const [counts] = createResource(dataVersion, () => commands.badgeCounts(localDay(new Date())));
  const [collapsed, setCollapsed] = createSignal(readCollapsed());
  const [selectedKey, setSelectedKey] = createSignal<string | null>(null);

  const entries = createMemo<Entry[]>(() => {
    const list: Entry[] = [];
    const pending = ready(counts)?.invitations ?? 0;
    if (pending > 0 || invitationsOnly())
      list.push({ kind: "invitations", key: "invitations", count: pending });
    const all = ready(calendars) ?? [];
    for (const account of ready(accounts) ?? []) {
      const own = all.filter((calendar) => calendar.account_id === account.account_id);
      if (own.length === 0) continue;
      const closed = collapsed().includes(account.account_id);
      list.push({ kind: "account", key: account.account_id, account, collapsed: closed });
      if (closed) continue;
      for (const calendar of own) list.push({ kind: "calendar", key: calendar.id, calendar });
    }
    return list;
  });
  // Nothing picked yet: the first calendar, so `b` then Space toggles it.
  const selected = () => {
    const picked = entries().findIndex((entry) => entry.key === selectedKey());
    if (picked >= 0) return picked;
    return Math.max(
      0,
      entries().findIndex((entry) => entry.kind === "calendar"),
    );
  };

  // The list only exists once its rows have loaded: focus waits for them.
  createEffect(() => {
    const label = focusWanted();
    if (label === null || (label === CALENDAR_LIST_LABEL && entries().length === 0)) return;
    queueMicrotask(() => {
      document.querySelector<HTMLElement>(`[data-sidebar] [aria-label="${t(label)}"]`)?.focus();
      setFocusWanted(null);
    });
  });
  onCleanup(() => setFocusWanted(null));
  const someHidden = () => (ready(calendars) ?? []).some((calendar) => !calendar.selected);

  const toggleCollapsed = (accountId: string) => {
    const next = collapsed().includes(accountId)
      ? collapsed().filter((id) => id !== accountId)
      : [...collapsed(), accountId];
    setCollapsed(next);
    setSelectedKey(accountId);
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
  };
  const filterAccount = (accountId: string) =>
    setCalendarAccount(calendarAccount() === accountId ? null : accountId);

  const act = (entry: Entry) => {
    if (entry.kind === "invitations") setInvitationsOnly(!invitationsOnly());
    else if (entry.kind === "account") toggleCollapsed(entry.account.account_id);
    else toggleShown(entry.calendar);
  };
  const open = (index: number) => {
    const entry = entries()[index];
    if (entry?.kind === "account") {
      filterAccount(entry.account.account_id);
      return;
    }
    if (entry?.kind === "invitations") setInvitationsOnly(true);
    focusPaneElement();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const entry = entries()[selected()];
    if (event.key === " " && entry) act(entry);
    else if (event.key === "s" && entry?.kind === "calendar") showOnly(entry.calendar.id);
    else if (event.key === "a") showOnly(null);
    else return;
    event.preventDefault();
  };

  return (
    <>
      <MiniMonth />
      <div class="flex h-5 items-center justify-between px-2">
        <h3 class="flex items-center gap-1.5 text-xs font-medium text-muted">
          {t("Calendars")} <KeyPill keys={["b"]} class="opacity-60" />
        </h3>
        <Show when={someHidden()}>
          <button
            type="button"
            onClick={() => showOnly(null)}
            class="flex items-center gap-1 text-xs text-muted hover:text-text"
          >
            {t("Show all")} <KeyPill keys={["a"]} class="opacity-60" />
          </button>
        </Show>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: keys bubble up from the list inside */}
      <div class="-mx-2 min-h-0 flex-1" onKeyDown={onKeyDown}>
        <List
          items={entries()}
          label={t(CALENDAR_LIST_LABEL)}
          rowHeight={28}
          selectedIndex={selected()}
          onSelect={(index) => setSelectedKey(entries()[index]?.key ?? null)}
          onOpen={open}
          renderRow={(entry) => (
            <SidebarRow
              entry={entry}
              filtered={calendarAccount()}
              onAct={(alt) => {
                if (alt && entry.kind === "calendar") showOnly(entry.calendar.id);
                else if (entry.kind === "account") filterAccount(entry.account.account_id);
                else act(entry);
              }}
              onCollapse={toggleCollapsed}
            />
          )}
        />
      </div>
      <p class="flex flex-wrap gap-1 px-2 text-xs text-muted">
        <KeyPill keys={["space"]} label={t("show / hide")} />
        <KeyPill keys={["s"]} label={t("only this one")} />
        <KeyPill keys={["d"]} label={t("go to a date")} />
      </p>
    </>
  );
}

function SidebarRow(props: {
  entry: Entry;
  /** The account the view is limited to, if any. */
  filtered: string | null;
  /** A click; `alt`: Option/Alt was held. */
  onAct: (alt: boolean) => void;
  onCollapse: (accountId: string) => void;
}): JSX.Element {
  const dimmed = () =>
    props.filtered !== null &&
    props.entry.kind !== "invitations" &&
    (props.entry.kind === "account"
      ? props.entry.account.account_id
      : props.entry.calendar.account_id) !== props.filtered;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the list owns the keys (Space, Enter)
    // biome-ignore lint/a11y/noStaticElementInteractions: the row is a listbox option
    <div
      class="flex h-full w-full min-w-0 items-center gap-2 text-sm"
      classList={{ "opacity-50": dimmed() }}
      onClick={(event) => props.onAct(event.altKey)}
    >
      <Switch>
        <Match when={props.entry.kind === "invitations" && props.entry}>
          {(entry) => (
            <>
              <MailQuestion size={14} class="shrink-0 text-muted" />
              <span class="truncate" classList={{ "text-accent": invitationsOnly() }}>
                {t("Invitations")}
              </span>
              <Show when={entry().count > 0}>
                <span class="ml-auto shrink-0 text-xs text-muted tabular-nums">
                  {entry().count}
                </span>
              </Show>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "account" && props.entry}>
          {(entry) => (
            <>
              <button
                type="button"
                tabIndex={-1}
                aria-label={entry().collapsed ? t("Expand") : t("Collapse")}
                aria-expanded={!entry().collapsed}
                onClick={(event) => {
                  event.stopPropagation();
                  props.onCollapse(entry().account.account_id);
                }}
                class="-ml-1 flex size-4 shrink-0 items-center justify-center rounded text-muted hover:text-text"
              >
                <ChevronRight
                  size={12}
                  class="transition-transform"
                  classList={{ "rotate-90": !entry().collapsed }}
                />
              </button>
              <Avatar name={entry().account.name} src={entry().account.avatar} size={18} />
              <span
                class="truncate text-xs"
                classList={{
                  "font-semibold text-text": props.filtered === entry().account.account_id,
                  "text-muted": props.filtered !== entry().account.account_id,
                }}
                title={entry().account.name}
              >
                {entry().account.email}
              </span>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "calendar" && props.entry}>
          {(entry) => (
            <>
              <span
                aria-hidden="true"
                title={t("Option-click: show only this one")}
                class="ml-4 flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border-2"
                style={{
                  "border-color": entry().calendar.color ?? "var(--accent)",
                  background: entry().calendar.selected
                    ? (entry().calendar.color ?? "var(--accent)")
                    : "transparent",
                  color: "var(--on-color)",
                }}
              >
                <Show when={entry().calendar.selected}>
                  <Check size={10} stroke-width={3.5} />
                </Show>
              </span>
              <span class="truncate" classList={{ "text-muted": !entry().calendar.selected }}>
                {entry().calendar.name}
                <Show when={!entry().calendar.selected}>
                  <span class="sr-only"> ({t("hidden")})</span>
                </Show>
              </span>
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}

/** Six weeks around the shown month; arrow keys or hjkl move, Enter jumps the view there. */
function MiniMonth(): JSX.Element {
  const [cursor, setCursor] = createSignal(pickedDay() ?? localDay(new Date()));
  // Moving within the month keeps the grid, and so the events read for its dots.
  const month = createMemo(() => cursor().slice(0, 7));
  const grid = createMemo(() => monthGrid(`${month()}-01`));
  const first = () => grid()[0] ?? month();
  const last = () => grid()[41] ?? month();
  const [events] = createResource(
    () => ({
      from: first(),
      to: addDays(last(), 1),
      account: calendarAccount(),
      version: dataVersion(),
    }),
    ({ from, to, account }) =>
      commands.events(parseDay(from).toISOString(), parseDay(to).toISOString(), from, to, account),
  );
  const weeks = createMemo(() =>
    Array.from({ length: 6 }, (_, index) => grid().slice(index * 7, index * 7 + 7)),
  );
  const dots = createMemo(() => busyDays(ready(events) ?? [], first(), last()));
  const today = () => localDay(new Date());
  const synced = (day: string) => weekIsSynced(weekStart(parseDay(day)), new Date());
  const title = () =>
    new Intl.DateTimeFormat(intlLocale(), { month: "long", year: "numeric" }).format(
      parseDay(cursor()),
    );
  const weekdays = () =>
    grid()
      .slice(0, 7)
      .map((day) =>
        new Intl.DateTimeFormat(intlLocale(), { weekday: "narrow" }).format(parseDay(day)),
      );
  const cellId = (day: string) => `mini-month-${day}`;

  const pick = (day: string) => {
    setCursor(day);
    if (!synced(day)) {
      showToast(t("Synced from 7 days back to 60 ahead"));
      return;
    }
    pickDay(day);
    focusPaneElement();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const moves: Record<string, () => string> = {
      ArrowLeft: () => addDays(cursor(), -1),
      h: () => addDays(cursor(), -1),
      ArrowRight: () => addDays(cursor(), 1),
      l: () => addDays(cursor(), 1),
      ArrowUp: () => addDays(cursor(), -7),
      k: () => addDays(cursor(), -7),
      ArrowDown: () => addDays(cursor(), 7),
      j: () => addDays(cursor(), 7),
      PageUp: () => addMonths(cursor(), -1),
      PageDown: () => addMonths(cursor(), 1),
      t: today,
    };
    const move = moves[event.key];
    if (move) setCursor(move());
    else if (event.key === "Enter" || event.key === " ") pick(cursor());
    else return;
    event.preventDefault();
  };

  const monthButton =
    "flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text";

  return (
    <section class="flex flex-col gap-1 px-1">
      <div class="flex items-center gap-1 pl-1">
        <h3 class="flex-1 truncate text-sm font-medium first-letter:uppercase">{title()}</h3>
        <button
          type="button"
          aria-label={t("Previous month")}
          onClick={() => setCursor(addMonths(cursor(), -1))}
          class={monthButton}
        >
          <ChevronLeft size={14} />
        </button>
        <button
          type="button"
          onClick={() => pick(today())}
          class="h-6 rounded px-1.5 text-xs text-muted hover:bg-elev-2 hover:text-text"
        >
          {t("Today")}
        </button>
        <button
          type="button"
          aria-label={t("Next month")}
          onClick={() => setCursor(addMonths(cursor(), 1))}
          class={monthButton}
        >
          <ChevronRight size={14} />
        </button>
      </div>
      <table
        // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: WAI-ARIA's date picker grid
        role="grid"
        tabIndex={0}
        aria-label={t(MINI_MONTH_LABEL)}
        aria-activedescendant={cellId(cursor())}
        onKeyDown={onKeyDown}
        class="group w-full table-fixed rounded-md text-center text-xs outline-none"
      >
        <thead>
          <tr>
            <For each={weekdays()}>
              {(weekday) => (
                <th scope="col" class="pb-1 text-[0.625rem] font-normal text-muted">
                  {weekday}
                </th>
              )}
            </For>
          </tr>
        </thead>
        <tbody>
          <For each={weeks()}>
            {(week) => (
              <tr>
                <For each={week}>
                  {(day) => (
                    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: a gridcell, inside role="grid"
                    <td id={cellId(day)} aria-selected={day === cursor()} class="p-0">
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={day}
                        aria-current={day === today() ? "date" : undefined}
                        onClick={() => pick(day)}
                        class="relative flex h-7 w-full flex-col items-center justify-center rounded-md tabular-nums hover:bg-elev-2"
                        classList={{
                          "text-muted": day.slice(0, 7) !== month(),
                          "opacity-40": !synced(day),
                          "bg-elev-2": day === pickedDay(),
                          "group-focus:ring-1 group-focus:ring-accent": day === cursor(),
                        }}
                      >
                        <span
                          class="flex size-5 items-center justify-center rounded-full"
                          classList={{
                            "bg-accent font-semibold text-accent-contrast": day === today(),
                          }}
                        >
                          {Number(day.slice(8))}
                        </span>
                        <span
                          class="absolute bottom-0.5 size-1 rounded-full"
                          classList={{ "bg-muted": dots().has(day) }}
                        />
                      </button>
                    </td>
                  )}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </section>
  );
}
