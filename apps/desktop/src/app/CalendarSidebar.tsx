import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ChevronDown from "lucide-solid/icons/chevron-down";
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
import { type CalendarView, commands } from "../bindings";
import { intlLocale, t } from "../i18n";
import { mutedColor } from "../theme/tag-colors";
import { iconButton, menuContent, menuItem, primaryButton } from "../ui/inputs";
import { List } from "../ui/List";
import { SectionHeader } from "../ui/SectionHeader";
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
  setEditingEvent,
  setInvitationsOnly,
} from "./calendar";
import { focusPaneElement, setSidebarOpen, showError, showToast } from "./state";

/** Labels of the sidebar's two parts: `b` focuses the calendars, `d` the mini month. */
export const CALENDAR_LIST_LABEL = "Calendars";
export const MINI_MONTH_LABEL = "Go to a date";

type Entry =
  | { kind: "calendar"; key: string; calendar: CalendarView }
  | { kind: "invitations"; key: string; count: number };

const [focusWanted, setFocusWanted] = createSignal<string | null>(null);

/** Opens the sidebar if needed and puts the keyboard in one of its parts, once it has loaded. */
export function focusCalendarSidebar(label: string): void {
  setSidebarOpen(true);
  setFocusWanted(label);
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

const filterAccount = (accountId: string) =>
  setCalendarAccount(calendarAccount() === accountId ? null : accountId);

/**
 * The Calendar sidebar: a mini month to jump to a day, then every calendar with a hollow square in
 * its own color, and the invitations waiting for an answer.
 */
export function CalendarSidebar(): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.calendarAccounts());
  const [calendars] = createResource(dataVersion, () => commands.calendars(null));
  const [counts] = createResource(dataVersion, () => commands.badgeCounts(localDay(new Date())));
  const [selectedKey, setSelectedKey] = createSignal<string | null>(null);

  const entries = createMemo<Entry[]>(() => {
    const list: Entry[] = (ready(calendars) ?? []).map((calendar) => ({
      kind: "calendar",
      key: calendar.id,
      calendar,
    }));
    // Last, so its row coming and going never moves a calendar under the pointer.
    const count = ready(counts)?.invitations ?? 0;
    if (count > 0) list.push({ kind: "invitations", key: "invitations", count });
    return list;
  });
  const selected = () =>
    Math.max(
      0,
      entries().findIndex((entry) => entry.key === selectedKey()),
    );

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
  const multiAccount = () => new Set((ready(calendars) ?? []).map((c) => c.account_id)).size > 1;

  const act = (entry: Entry) => {
    if (entry.kind === "invitations") setInvitationsOnly(!invitationsOnly());
    else toggleShown(entry.calendar);
  };
  const open = (index: number) => {
    if (entries()[index]?.kind === "invitations") setInvitationsOnly(true);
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
      <Show when={(ready(accounts) ?? []).some((account) => account.enabled)}>
        <button
          type="button"
          onClick={() =>
            setEditingEvent({
              day: pickedDay() ?? undefined,
              accountId: calendarAccount() ?? undefined,
            })
          }
          class={`${primaryButton} w-full`}
        >
          {t("New event")}
        </button>
      </Show>
      <MiniMonth />
      <SectionHeader plain title={t("Calendars")} class="mt-1 h-5 px-1" />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: keys bubble up from the list inside */}
      <div class="-mx-2 min-h-0 flex-1" onKeyDown={onKeyDown}>
        <List
          items={entries()}
          label={t(CALENDAR_LIST_LABEL)}
          rowHeight={30}
          selectedIndex={selected()}
          onSelect={(index) => setSelectedKey(entries()[index]?.key ?? null)}
          onOpen={open}
          renderRow={(entry) => (
            <SidebarRow
              entry={entry}
              filtered={calendarAccount()}
              menu={{ someHidden: someHidden(), multiAccount: multiAccount() }}
              onAct={(alt) => {
                if (alt && entry.kind === "calendar") showOnly(entry.calendar.id);
                else act(entry);
              }}
            />
          )}
        />
      </div>
    </>
  );
}

function CalendarMenu(props: {
  calendar: CalendarView;
  someHidden: boolean;
  multiAccount: boolean;
}): JSX.Element {
  return (
    // The row's own click would show or hide the calendar.
    // biome-ignore lint/a11y/noStaticElementInteractions: stops the click reaching the row
    // biome-ignore lint/a11y/useKeyWithClickEvents: the button inside has the keys
    <span class="ml-auto flex shrink-0" onClick={(event) => event.stopPropagation()}>
      {/* Non-modal: picking an entry re-renders the rows under it; a modal menu left the app aria-hidden. */}
      <DropdownMenu modal={false}>
        <DropdownMenu.Trigger
          tabIndex={-1}
          aria-label={t("Options for {name}", { name: props.calendar.name })}
          title={t("More options")}
          class={`${iconButton} size-5`}
        >
          <ChevronDown size={13} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class={menuContent}>
            <DropdownMenu.Item class={menuItem} onSelect={() => showOnly(props.calendar.id)}>
              {t("Show only this one")}
            </DropdownMenu.Item>
            <Show when={props.someHidden}>
              <DropdownMenu.Item class={menuItem} onSelect={() => showOnly(null)}>
                {t("Show all")}
              </DropdownMenu.Item>
            </Show>
            <Show when={props.multiAccount}>
              <DropdownMenu.Item
                class={menuItem}
                onSelect={() => filterAccount(props.calendar.account_id)}
              >
                {calendarAccount() === props.calendar.account_id
                  ? t("Show every account")
                  : t("Only this account")}
              </DropdownMenu.Item>
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
    </span>
  );
}

function SidebarRow(props: {
  entry: Entry;
  /** The account the view is limited to, if any. */
  filtered: string | null;
  menu: { someHidden: boolean; multiAccount: boolean };
  /** A click; `alt`: Option/Alt was held. */
  onAct: (alt: boolean) => void;
}): JSX.Element {
  const dimmed = () =>
    props.filtered !== null &&
    props.entry.kind === "calendar" &&
    props.entry.calendar.account_id !== props.filtered;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the list owns the keys (Space, Enter)
    // biome-ignore lint/a11y/noStaticElementInteractions: the row is a listbox option
    <div
      class="flex h-full w-full min-w-0 items-center gap-2.5 text-row"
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
              <span class="ml-auto shrink-0 font-mono text-mono text-muted tabular-nums">
                {entry().count}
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
                class="size-3.5 shrink-0 rounded-[4px] border-2"
                style={{
                  "border-color": entry().calendar.selected
                    ? mutedColor(entry().calendar.color ?? "var(--accent)")
                    : "var(--border-strong)",
                }}
              />
              <span class="truncate" classList={{ "text-muted": !entry().calendar.selected }}>
                {entry().calendar.name}
                <Show when={!entry().calendar.selected}>
                  <span class="sr-only"> ({t("hidden")})</span>
                </Show>
              </span>
              <CalendarMenu
                calendar={entry().calendar}
                someHidden={props.menu.someHidden}
                multiAccount={props.menu.multiAccount}
              />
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
  // Only the weeks holding days of the month: four to six rows.
  const weeks = createMemo(() =>
    Array.from({ length: 6 }, (_, index) => grid().slice(index * 7, index * 7 + 7)).filter((week) =>
      week.some((day) => day.slice(0, 7) === month()),
    ),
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

  const monthButton = `${iconButton} size-6`;

  return (
    <section class="flex flex-col gap-1 px-1">
      <div class="flex items-center gap-1 pl-1">
        <h3 class="flex-1 truncate text-row font-semibold first-letter:uppercase">{title()}</h3>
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
        class="group w-full table-fixed rounded-tile text-center text-meta outline-none"
      >
        <thead>
          <tr>
            <For each={weekdays()}>
              {(weekday) => (
                <th scope="col" class="pb-1.5 text-[0.625rem] font-normal text-muted">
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
                    <td id={cellId(day)} aria-selected={day === cursor()} class="p-0.5">
                      <Show when={day.slice(0, 7) === month()}>
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={day}
                          aria-current={day === today() ? "date" : undefined}
                          onClick={() => pick(day)}
                          class="relative flex h-6 w-full items-center justify-center rounded-key tabular-nums"
                          classList={{
                            "bg-accent font-semibold text-accent-contrast": day === today(),
                            "hover:bg-hover": day !== today(),
                            "opacity-40": !synced(day),
                            "bg-selected": day === pickedDay() && day !== today(),
                            "group-focus:ring-1 group-focus:ring-accent": day === cursor(),
                          }}
                        >
                          {Number(day.slice(8))}
                          <Show when={dots().has(day) && day !== today()}>
                            <span class="absolute -bottom-px size-[3px] rounded-full bg-accent" />
                          </Show>
                        </button>
                      </Show>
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
