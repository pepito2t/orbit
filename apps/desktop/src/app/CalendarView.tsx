import CalendarDays from "lucide-solid/icons/calendar-days";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Clock from "lucide-solid/icons/clock";
import LinkIcon from "lucide-solid/icons/link";
import ListIcon from "lucide-solid/icons/list";
import MailQuestion from "lucide-solid/icons/mail-question-mark";
import MapPin from "lucide-solid/icons/map-pin";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import Plus from "lucide-solid/icons/plus";
import Video from "lucide-solid/icons/video";
import X from "lucide-solid/icons/x";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { commands, type EventScope, type EventView } from "../bindings";
import { intlLocale, t } from "../i18n";
import { cycleAccount, type SwitchableAccount } from "../ui/AccountSwitcher";
import { Avatar } from "../ui/Avatar";
import { copyText } from "../ui/clipboard";
import { DETAIL_WIDTH } from "../ui/DetailPane";
import { Dialog } from "../ui/Dialog";
import {
  dangerFillButton,
  iconButton,
  primaryButton,
  secondaryButton,
  smallButton,
} from "../ui/inputs";
import { List } from "../ui/List";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { RowMenu, type RowMenuItem } from "../ui/RowMenu";
import { openApps } from "./AppsSettings";
import { dataVersion, loadState, notifyDataChanged, ready } from "./blocks";
import { CALENDAR_LIST_LABEL, focusCalendarSidebar, MINI_MONTH_LABEL } from "./CalendarSidebar";
import { CalendarWeek, isoWeek, weekIsSynced, weekStart } from "./CalendarWeek";
import {
  addDays,
  agendaOrder,
  calendarAccount,
  dayLabel,
  descriptionText,
  eventColor,
  eventDay,
  eventTitle,
  eventToShow,
  invitationsOnly,
  listDay,
  localDay,
  localTime,
  parseDay,
  pickedDay,
  setCalendarAccount,
  setEditingEvent,
  setEventToShow,
  setInvitationsOnly,
  setShownWeek,
  timeRange,
} from "./calendar";
import { errorMessage } from "./errors";
import { openExternal } from "./links";
import { MEETING_NOTES_KEY, openEventNotes } from "./MeetingNotesButton";
import { joinMeeting, startInstantMeeting, videoProvider } from "./meetings";
import { focusPaneIfIdle, showError, showToast, sidebarOpen } from "./state";
import { clock } from "./time-groups";

/** The menu key of the week or agenda itself, around the events. */
const BACKGROUND_KEY = "calendar";
const VIEW_KEY = "orbit.calendar.view";
const RESPONSE_LABELS: Record<string, string> = {
  accepted: "Yes",
  tentative: "Maybe",
  declined: "No",
  needsAction: "No reply",
};

const DAYS_AHEAD = 30;
const PANE_WIDTH = { ...DETAIL_WIDTH, initial: 300, min: 280 };

const chip =
  "flex h-6 items-center gap-1.5 rounded-full border border-border px-2 text-meta text-muted hover:bg-hover hover:text-text aria-pressed:border-transparent aria-pressed:bg-accent-soft aria-pressed:text-accent";
const segment =
  "flex h-6 items-center gap-1.5 rounded-key border border-transparent px-2.5 text-row text-muted hover:text-text aria-pressed:border-border aria-pressed:bg-elev-2 aria-pressed:font-medium aria-pressed:text-text";

/** "8 – 14 December 2026", in the user's language. */
const weekRange = (start: Date): string =>
  new Intl.DateTimeFormat(intlLocale(), {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).formatRange(start, new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6));

export function CalendarView(props: { paneIndex: number; focused: boolean }): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.calendarAccounts());
  const enabled = () => (ready(accounts) ?? []).filter((entry) => entry.enabled);
  const switchable = (): SwitchableAccount[] =>
    enabled().map((entry) => ({
      id: entry.account_id,
      name: entry.name,
      detail: entry.email,
      avatar: entry.avatar,
    }));
  const activeAccount = () =>
    switchable().some((entry) => entry.id === calendarAccount()) ? calendarAccount() : null;

  const [view, setViewState] = createSignal<"agenda" | "week">(
    localStorage.getItem(VIEW_KEY) === "week" ? "week" : "agenda",
  );
  let root: HTMLElement | undefined;
  /** Switching view moves the focus with it, so the keys keep working. */
  const setView = (next: "agenda" | "week") => {
    if (next === "week") setInvitationsOnly(false);
    setViewState(next);
    localStorage.setItem(VIEW_KEY, next);
    queueMicrotask(() =>
      root
        ?.querySelector<HTMLElement>(next === "week" ? "[data-week]" : '[role="listbox"]')
        ?.focus(),
    );
  };
  const [week, setWeek] = createSignal(weekStart(new Date()));
  // The sidebar follows the focused pane: with two calendars side by side, the one in use.
  createEffect(() => {
    if (props.focused) setShownWeek(view() === "week" ? week() : null);
  });
  onCleanup(() => props.focused && setShownWeek(null));
  const shiftedWeek = (step: number) => {
    const next = new Date(week());
    next.setDate(next.getDate() + 7 * step);
    return next;
  };
  const canMoveWeek = (step: number) => weekIsSynced(shiftedWeek(step), new Date());
  const moveWeek = (step: number) => {
    if (canMoveWeek(step)) setWeek(shiftedWeek(step));
  };
  const [events, { refetch: refetchEvents }] = createResource(
    () => ({
      account: activeAccount(),
      version: dataVersion(),
      view: view(),
      week: week(),
      invitations: invitationsOnly(),
    }),
    ({ account, view, week, invitations }) => {
      // The invitations the badge counts, from the same query: every account, however far ahead.
      if (invitations && view === "agenda") return commands.pendingInvitations();
      const now = new Date();
      const from =
        view === "week" ? week : new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const span = view === "week" ? 7 : DAYS_AHEAD;
      const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + span);
      return commands.events(
        from.toISOString(),
        to.toISOString(),
        localDay(from),
        localDay(to),
        account,
      );
    },
  );
  const items = createMemo(() => agendaOrder(ready(events) ?? [], localDay(new Date())));
  const [counts] = createResource(dataVersion, () => commands.badgeCounts());
  const [soon] = createResource(
    () => [dataVersion(), clock()],
    () => commands.eventsStartingSoon(),
  );
  // Two accounts invited to one meeting share its id: tell them apart by calendar.
  const keyOf = (event: EventView) => `${event.calendar_id}/${event.id}`;
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const selected = createMemo(() => {
    const index = items().findIndex((event) => keyOf(event) === selectedId());
    return index === -1 ? 0 : index;
  });
  const showPane = () => detailOpen() && current() !== undefined;
  const [detailOpen, setDetailOpen] = createSignal(false);
  const [paneWidth, setPaneWidth] = createColumnWidth("detail-calendar", PANE_WIDTH);
  // The agenda list always has a cursor; the week has none until an event is picked.
  // An event starting soon may sit outside the loaded week or account: it opens all the same.
  const current = () =>
    selectedId() === null && view() === "week"
      ? undefined
      : ((ready(soon) ?? []).find((event) => keyOf(event) === selectedId()) ?? items()[selected()]);
  const showDetail = (event: EventView) => {
    setSelectedId(keyOf(event));
    setDetailOpen(true);
  };
  const closeDetail = () => {
    setDetailOpen(false);
    setSelectedId(null);
    queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
  };
  const [scopeAsk, setScopeAsk] = createSignal<{
    event: EventView;
    then: (scope: EventScope) => void;
    title: string;
  } | null>(null);
  /** Recurring events ask first whether the change is for this occurrence or the series. */
  const withScope = (event: EventView, title: string, then: (scope: EventScope) => void) => {
    if (event.recurring) setScopeAsk({ event, then, title });
    else then("occurrence");
  };
  const edit = (event: EventView) => {
    if (!event.editable) {
      showToast(
        event.response
          ? event.can_respond
            ? t("Invitation: answer Yes, Maybe or No.")
            : t("Invitation: reply from the invitation email.")
          : t("Read-only calendar."),
      );
      return;
    }
    withScope(event, t("Edit"), (scope) => {
      if (scope === "occurrence") {
        setEditingEvent({ event, calendarId: event.calendar_id, scope });
        return;
      }
      commands
        .eventSeries(event.calendar_id, event.id)
        .then((series) =>
          setEditingEvent({
            event: series,
            calendarId: event.calendar_id,
            scope,
            occurrenceId: event.id,
          }),
        )
        .catch((failure: unknown) =>
          showToast(errorMessage(failure, t("Couldn't find the series.")), "error"),
        );
    });
  };
  const respond = (event: EventView, response: string) => {
    if (!event.response) {
      showToast(t("This isn't an invitation."));
      return;
    }
    withScope(event, t(RESPONSE_LABELS[response] ?? "Reply"), (scope) => {
      commands
        .respondEvent(event.calendar_id, event.id, response, scope)
        .then(() => {
          notifyDataChanged();
          showToast(
            t("Reply sent: {answer}", { answer: t(RESPONSE_LABELS[response] ?? response) }),
            "success",
          );
        })
        .catch((failure: unknown) =>
          showToast(errorMessage(failure, t("Couldn't send the reply.")), "error"),
        );
    });
  };
  const waitingInvitations = () => ready(counts)?.invitations ?? 0;
  const showInvitationsChip = () => !invitationsOnly() && waitingInvitations() > 0;
  const needsPermission = () => (ready(accounts) ?? []).length > 0 && enabled().length === 0;
  const errors = () => (ready(accounts) ?? []).filter((entry) => entry.enabled && entry.error);

  createEffect(() => {
    if (events.state === "ready" && props.focused)
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
  });

  // A removed account: forget it, or the sidebar would dim every account.
  createEffect(() => {
    if (accounts.state === "ready" && calendarAccount() !== null && activeAccount() === null)
      setCalendarAccount(null);
  });

  createEffect(
    on(invitationsOnly, (only) => {
      if (only && view() === "week") setView("agenda");
    }),
  );

  // A day picked in the mini month: its first event in the agenda, else its week.
  createEffect(
    on(
      pickedDay,
      (day) => {
        if (!day) return;
        const today = localDay(new Date());
        const inAgenda =
          view() === "agenda" &&
          !invitationsOnly() &&
          day >= today &&
          day < addDays(today, DAYS_AHEAD);
        const first = items().find((event) => listDay(event, today) >= day);
        if (inAgenda && first) {
          setSelectedId(keyOf(first));
          return;
        }
        setWeek(weekStart(parseDay(day)));
        setView("week");
      },
      { defer: true },
    ),
  );

  createEffect(
    on(eventToShow, (event) => {
      if (!event) return;
      setEventToShow(null);
      const today = localDay(new Date());
      const day = eventDay(event);
      const over = event.all_day
        ? (event.end_date ?? "") <= today
        : localDay(new Date(event.end ?? event.start ?? "")) < today;
      if (over || day >= addDays(today, DAYS_AHEAD)) setView("week");
      if (view() === "week") setWeek(weekStart(parseDay(day)));
      showDetail(event);
    }),
  );

  const [toDelete, setToDelete] = createSignal<EventView | null>(null);
  const [deleteScope, setDeleteScope] = createSignal<EventScope>("occurrence");
  const [notifyGuests, setNotifyGuests] = createSignal(true);
  const askDelete = (event: EventView) => {
    if (!event.editable) {
      showToast(t("You can only delete your own events; for an invitation, answer No."));
      return;
    }
    setDeleteScope("occurrence");
    setNotifyGuests(true);
    setToDelete(event);
  };

  const remove = async (event: EventView) => {
    setToDelete(null);
    try {
      await commands.deleteEvent(event.calendar_id, event.id, deleteScope(), notifyGuests());
      notifyDataChanged();
      showToast(t("Event deleted"), "success");
    } catch (failure) {
      console.error("delete_event failed", failure);
      showToast(errorMessage(failure, t("Couldn't delete.")), "error");
    }
  };

  /** A new event on the chosen event's day, else today. */
  const create = () => {
    const chosen = current();
    setEditingEvent({
      day: chosen ? listDay(chosen, localDay(new Date())) : undefined,
      accountId: activeAccount() ?? undefined,
    });
  };

  /** Right-click on the week or agenda outside an event. */
  const backgroundMenu = (): RowMenuItem[][] => [
    [
      ...(enabled().length > 0 ? [{ label: t("New event"), run: create }] : []),
      ...(waitingInvitations() > 0 && !invitationsOnly()
        ? [
            {
              label: t("Invitations waiting: {count}", { count: waitingInvitations() }),
              run: () => setInvitationsOnly(true),
            },
          ]
        : []),
      ...(enabled().some((entry) => entry.provider === "google")
        ? [{ label: t("New meeting"), run: () => void startInstantMeeting() }]
        : []),
      {
        label: t("Sync now"),
        run: () =>
          commands
            .syncCalendarNow()
            .then(() => showToast(t("Sync started")))
            .catch((failure: unknown) => showError(failure, t("Couldn't sync."))),
      },
    ],
  ];

  const eventMenu = (key: string): RowMenuItem[][] => {
    if (key === BACKGROUND_KEY) return backgroundMenu();
    const event = [...items(), ...(ready(soon) ?? [])].find((entry) => keyOf(entry) === key);
    if (!event) return [];
    setSelectedId(key);
    const link = event.link;
    const canRespond = event.response && event.can_respond;
    return [
      [
        { label: t("Details"), run: () => showDetail(event) },
        ...(event.editable ? [{ label: t("Edit"), run: () => edit(event) }] : []),
        { label: t("Meeting notes"), run: () => openEventNotes(event) },
        ...(link
          ? [
              {
                label: event.microsoft ? t("Open in Outlook") : t("Open in Google Calendar"),
                run: () => openExternal(link),
              },
            ]
          : []),
      ],
      canRespond
        ? (["accepted", "tentative", "declined"] as const).map((answer) => ({
            label: t(RESPONSE_LABELS[answer] ?? answer),
            run: () => respond(event, answer),
          }))
        : [],
      event.editable ? [{ label: t("Delete"), danger: true, run: () => askDelete(event) }] : [],
    ];
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || (event.altKey && event.key !== "#")) return;
    if (!(event.target instanceof HTMLElement) || event.target.closest("input, textarea, select"))
      return;
    // The agenda's list, or its empty state when there is nothing to list.
    if (view() === "agenda" && !event.target.hasAttribute("data-autofocus")) return;
    const chosen = current();
    if (event.key === "Escape" && detailOpen()) {
      closeDetail();
    } else if (event.key === "c" && enabled().length > 0) {
      create();
    } else if (event.key === "e" && chosen) {
      edit(chosen);
    } else if (event.key === "w") {
      setView(view() === "week" ? "agenda" : "week");
    } else if (view() === "week" && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      moveWeek(event.key === "ArrowLeft" ? -1 : 1);
    } else if (view() === "week" && ["j", "k", "ArrowDown", "ArrowUp"].includes(event.key)) {
      const step = event.key === "j" || event.key === "ArrowDown" ? 1 : -1;
      const from = selectedId() === null ? -1 : selected();
      const next = items()[Math.min(Math.max(from + step, 0), items().length - 1)];
      if (next) setSelectedId(keyOf(next));
    } else if (view() === "week" && event.key === "Enter" && chosen) {
      showDetail(chosen);
    } else if (
      (event.key === "y" || event.key === "m" || event.key === "n") &&
      chosen?.response &&
      chosen.can_respond
    ) {
      respond(chosen, { y: "accepted", m: "tentative", n: "declined" }[event.key] as string);
    } else if (event.key === MEETING_NOTES_KEY && chosen) {
      openEventNotes(chosen);
    } else if ((event.key === "#" || event.key === "Backspace") && chosen) {
      askDelete(chosen);
    } else if (event.key === "]" || event.key === "[") {
      setCalendarAccount(cycleAccount(switchable(), activeAccount(), event.key === "]" ? 1 : -1));
    } else if (event.key === "b") {
      focusCalendarSidebar(CALENDAR_LIST_LABEL);
    } else if (event.key === "d") {
      focusCalendarSidebar(MINI_MONTH_LABEL);
    } else {
      return;
    }
    event.preventDefault();
  };

  return (
    <div class="flex h-full min-h-0 flex-col">
      <div
        role="toolbar"
        aria-label={t("Calendar view")}
        onKeyDown={onKeyDown}
        class="flex min-h-11 shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5"
      >
        <Show when={!sidebarOpen()}>
          <button
            type="button"
            aria-label={t("Show the sidebar")}
            title={t("Show the sidebar")}
            onClick={() => focusCalendarSidebar(CALENDAR_LIST_LABEL)}
            class={`${iconButton} size-6`}
          >
            <PanelLeftOpen size={13} />
          </button>
        </Show>
        <Show when={activeAccount() && !invitationsOnly()}>
          <button
            type="button"
            aria-pressed="true"
            title={t("Show every account")}
            onClick={() => setCalendarAccount(null)}
            class={chip}
          >
            {switchable().find((entry) => entry.id === activeAccount())?.detail} <X size={11} />
          </button>
        </Show>
        <Show when={invitationsOnly()}>
          <button
            type="button"
            aria-pressed="true"
            title={t("Show the whole agenda")}
            onClick={() => setInvitationsOnly(false)}
            class={chip}
          >
            {t("Invitations")} <X size={11} />
          </button>
        </Show>
        <Show when={view() === "week"}>
          <button
            type="button"
            onClick={() => setWeek(weekStart(new Date()))}
            class={secondaryButton}
          >
            {t("Today")}
          </button>
          <button
            type="button"
            aria-label={t("Previous week")}
            title={t("Previous week")}
            disabled={!canMoveWeek(-1)}
            onClick={() => moveWeek(-1)}
            class={`${iconButton} size-7`}
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            aria-label={t("Next week")}
            title={t("Next week")}
            disabled={!canMoveWeek(1)}
            onClick={() => moveWeek(1)}
            class={`${iconButton} size-7`}
          >
            <ChevronRight size={15} />
          </button>
          <h2 class="truncate text-[0.9375rem] font-semibold">{weekRange(week())}</h2>
          <span class="flex h-5.5 shrink-0 items-center rounded-full border border-border px-2 text-meta text-muted">
            {t("Week {number}", { number: isoWeek(week()) })}
          </span>
        </Show>
        <div class="ml-auto flex items-center gap-1">
          <Show when={view() === "week" && (!canMoveWeek(-1) || !canMoveWeek(1))}>
            <span class="text-meta text-muted">{t("Synced from 7 days back to 60 ahead")}</span>
          </Show>
          <div class="flex rounded-tile bg-hover p-0.5">
            <button
              type="button"
              aria-pressed={view() === "agenda"}
              onClick={() => setView("agenda")}
              class={segment}
            >
              <ListIcon size={13} />
              {t("Agenda")}
            </button>
            <button
              type="button"
              aria-pressed={view() === "week"}
              onClick={() => setView("week")}
              class={segment}
            >
              <CalendarDays size={13} />
              {t("Week")}
            </button>
          </div>
        </div>
      </div>
      <div class="flex min-h-0 flex-1">
        <section
          ref={root}
          aria-label={t("Calendar")}
          onKeyDown={onKeyDown}
          class="relative flex min-w-0 flex-1 flex-col"
          classList={{
            "border-r border-border": showPane(),
            "@3xl:max-w-lg": showPane() && view() === "agenda",
          }}
        >
          <Show when={(ready(soon) ?? []).length > 0 || showInvitationsChip()}>
            <div class="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2">
              <For each={ready(soon) ?? []}>
                {(event) => (
                  <button type="button" onClick={() => showDetail(event)} class={chip}>
                    <Clock size={11} class="text-accent" />
                    {t("Starting soon: {title} at {time}", {
                      title: eventTitle(event),
                      time: event.start ? localTime(new Date(event.start)) : "",
                    })}
                  </button>
                )}
              </For>
              <Show when={showInvitationsChip()}>
                <button type="button" onClick={() => setInvitationsOnly(true)} class={chip}>
                  <MailQuestion size={11} class="text-accent" />
                  {t("Invitations waiting: {count}", { count: waitingInvitations() })}
                </button>
              </Show>
            </div>
          </Show>
          <For each={errors()}>
            {(entry) => (
              <p role="alert" class="border-b border-border px-3 py-1.5 text-xs text-danger">
                {entry.email} : {entry.error}
              </p>
            )}
          </For>
          <RowMenu class="flex min-h-0 flex-1 flex-col" itemsFor={eventMenu}>
            <div data-row-key={BACKGROUND_KEY} class="contents">
              <Show when={view() === "week"}>
                <CalendarWeek
                  events={ready(events) ?? []}
                  start={week()}
                  selectedKey={selectedId()}
                  keyOf={keyOf}
                  onSelect={showDetail}
                  onOpen={edit}
                  onCreate={(day, time) =>
                    setEditingEvent({ day, time, accountId: activeAccount() ?? undefined })
                  }
                />
              </Show>
              <div class="min-h-0 flex-1" classList={{ hidden: view() === "week" }}>
                <List
                  items={items()}
                  {...loadState(events, refetchEvents)}
                  label={t("Agenda")}
                  rowHeight={48}
                  followSelection
                  selectedIndex={selected()}
                  onSelect={(index) => {
                    const event = items()[index];
                    setSelectedId(event ? keyOf(event) : null);
                  }}
                  onOpen={(index) => {
                    const event = items()[index];
                    if (event) showDetail(event);
                  }}
                  sectionOf={(event) => listDay(event, localDay(new Date()))}
                  renderSection={(day) => <AgendaDay day={day} />}
                  empty={
                    <Show when={events.state === "ready" && accounts.state === "ready"}>
                      <div
                        tabIndex={-1}
                        data-autofocus
                        class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted outline-none"
                      >
                        <Show
                          when={(ready(accounts) ?? []).length > 0 && !needsPermission()}
                          fallback={
                            <>
                              <p>
                                {needsPermission()
                                  ? t("Reconnect your Google account to allow calendar access.")
                                  : t("Connect a calendar to see your agenda.")}
                              </p>
                              <button
                                type="button"
                                onClick={() => openApps("calendar")}
                                class={secondaryButton}
                              >
                                {t("Open Calendar in Apps")}
                              </button>
                            </>
                          }
                        >
                          <p>
                            {invitationsOnly()
                              ? t("No invitation waiting for an answer.")
                              : t("Nothing planned for the next {count} days.", {
                                  count: DAYS_AHEAD,
                                })}
                          </p>
                          <button
                            type="button"
                            title={t("New event")}
                            onClick={create}
                            class={smallButton}
                          >
                            <Plus size={12} /> {t("New event")}
                          </button>
                        </Show>
                      </div>
                    </Show>
                  }
                  renderRow={(event) => (
                    <EventRow
                      event={event}
                      rowKey={keyOf(event)}
                      onClick={() => setDetailOpen(true)}
                    />
                  )}
                />
              </div>
            </div>
          </RowMenu>
        </section>
        <Show when={showPane() ? current() : undefined}>
          {(event) => (
            <aside
              aria-label={t("Details")}
              onKeyDown={(key) => key.key === "Escape" && closeDetail()}
              style={{ width: `${paneWidth()}px` }}
              class="relative hidden max-w-[calc(100%-18rem)] shrink-0 flex-col @3xl:flex"
            >
              <ResizeHandle
                side="right"
                width={paneWidth()}
                onChange={setPaneWidth}
                {...PANE_WIDTH}
              />
              <RowMenu class="flex min-h-0 flex-1 flex-col" itemsFor={eventMenu}>
                <div data-row-key={keyOf(event())} class="flex min-h-0 flex-1 flex-col">
                  <EventDetails
                    event={event()}
                    onClose={closeDetail}
                    onRespond={(response) => respond(event(), response)}
                    onEdit={() => edit(event())}
                  />
                </div>
              </RowMenu>
            </aside>
          )}
        </Show>
      </div>
      <Dialog
        open={scopeAsk() !== null}
        onOpenChange={(open) => !open && setScopeAsk(null)}
        title={t("{action}: recurring event", { action: scopeAsk()?.title ?? "" })}
      >
        <div class="flex justify-end gap-2">
          <button
            type="button"
            autofocus
            onClick={() => {
              const ask = scopeAsk();
              setScopeAsk(null);
              ask?.then("occurrence");
            }}
            class={secondaryButton}
          >
            {t("This occurrence")}
          </button>
          <button
            type="button"
            onClick={() => {
              const ask = scopeAsk();
              setScopeAsk(null);
              ask?.then("series");
            }}
            class={primaryButton}
          >
            {t("Whole series")}
          </button>
        </div>
      </Dialog>
      <Dialog
        open={toDelete() !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        title={t("Delete this event?")}
      >
        <p class="mb-3 text-muted">
          {t("“{title}” will also disappear from your calendar.", {
            title: toDelete()?.title ?? "",
          })}
        </p>
        <Show when={toDelete()?.recurring}>
          <fieldset class="mb-3 flex gap-1.5">
            <legend class="sr-only">{t("Scope")}</legend>
            <button
              type="button"
              aria-pressed={deleteScope() === "occurrence"}
              onClick={() => setDeleteScope("occurrence")}
              class={chip}
            >
              {t("This occurrence")}
            </button>
            <button
              type="button"
              aria-pressed={deleteScope() === "series"}
              onClick={() => setDeleteScope("series")}
              class={chip}
            >
              {t("Whole series")}
            </button>
          </fieldset>
        </Show>
        <Show when={(toDelete()?.attendees.length ?? 0) > 0 && toDelete()?.microsoft}>
          <p class="mb-3 text-sm text-muted">{t("Outlook tells the guests it is cancelled.")}</p>
        </Show>
        <Show when={(toDelete()?.attendees.length ?? 0) > 0 && !toDelete()?.microsoft}>
          <label class="mb-3 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={notifyGuests()}
              onChange={(event) => setNotifyGuests(event.currentTarget.checked)}
            />
            {t("Notify guests of the cancellation")}
          </label>
        </Show>
        <div class="flex justify-end gap-2">
          <button type="button" onClick={() => setToDelete(null)} class={secondaryButton}>
            {t("Cancel")}
          </button>
          <button
            type="button"
            autofocus
            onClick={() => {
              const event = toDelete();
              if (event) void remove(event);
            }}
            class={dangerFillButton}
          >
            {t("Delete")}
          </button>
        </div>
      </Dialog>
    </div>
  );
}

/** A day's heading in the agenda: today stands out, and today and tomorrow say their date. */
function AgendaDay(props: { day: string }): JSX.Element {
  const today = () => localDay(clock());
  const isToday = () => props.day === today();
  const date = () =>
    props.day === today() || props.day === addDays(today(), 1)
      ? new Intl.DateTimeFormat(intlLocale(), {
          weekday: "long",
          day: "numeric",
          month: "long",
        }).format(parseDay(props.day))
      : null;
  return (
    <span
      aria-current={isToday() ? "date" : undefined}
      class="flex w-full items-baseline gap-2 border-t border-border pt-1.5 text-sm"
      classList={{ "font-semibold text-accent": isToday(), "font-medium text-text": !isToday() }}
    >
      {dayLabel(props.day, clock())}
      <Show when={date()}>
        {(text) => <span class="text-xs font-normal text-muted">{text()}</span>}
      </Show>
    </span>
  );
}

/** Where an event stands against the clock, for today's agenda. */
function eventTiming(event: EventView, now: Date): "past" | "now" | "later" {
  if (event.all_day || !event.start || !event.end) return "later";
  if (new Date(event.end) <= now) return "past";
  return new Date(event.start) <= now ? "now" : "later";
}

function EventRow(props: { event: EventView; rowKey: string; onClick: () => void }): JSX.Element {
  const timing = () => eventTiming(props.event, clock());
  const timed = () => !props.event.all_day && props.event.start && props.event.end;
  return (
    // biome-ignore lint/a11y: the list owns keyboard access; Enter opens the details
    <div
      data-row-key={props.rowKey}
      onClick={props.onClick}
      class="flex w-full min-w-0 items-center gap-3 py-1"
      classList={{ "opacity-50": props.event.declined || timing() === "past" }}
    >
      <span class="h-8 w-1 shrink-0 rounded-full" style={{ background: eventColor(props.event) }} />
      <span class="flex w-16 shrink-0 flex-col text-xs tabular-nums leading-tight">
        <Show when={timed()} fallback={<span class="text-muted">{timeRange(props.event)}</span>}>
          <span class="font-medium text-text">{localTime(new Date(props.event.start ?? ""))}</span>
          <span class="text-muted">{localTime(new Date(props.event.end ?? ""))}</span>
        </Show>
      </span>
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="flex min-w-0 items-center gap-2">
          <span class="truncate font-medium" classList={{ "line-through": props.event.declined }}>
            {eventTitle(props.event)}
          </span>
          <Show when={timing() === "now"}>
            <span class="shrink-0 rounded-full bg-danger-soft px-1.5 text-[0.625rem] font-medium text-danger">
              {t("Now")}
            </span>
          </Show>
        </span>
        <Show when={props.event.location}>
          <span class="truncate text-xs text-muted">{props.event.location}</span>
        </Show>
      </div>
      <Show when={timing() !== "past" && props.event.meet}>
        {(meet) => (
          <button
            type="button"
            onClick={(click) => {
              click.stopPropagation();
              joinMeeting({
                url: meet(),
                eventId: props.event.id,
                title: eventTitle(props.event),
              }).catch((failure: unknown) => showError(failure, t("Couldn't open the link.")));
            }}
            class="mr-1.5 flex h-6 shrink-0 items-center gap-1 rounded-key bg-accent px-2 text-meta font-medium text-accent-contrast hover:bg-accent-hover"
          >
            <Video size={13} />
            {t("Join")}
          </button>
        )}
      </Show>
    </div>
  );
}

const ATTENDEE_LABELS: Record<string, string> = {
  accepted: "Going",
  tentative: "Maybe",
  declined: "Declined",
  needsAction: "No reply",
};

/** "Wednesday 10 December", always the date: the week around it already says how far it is. */
const fullDay = (day: string): string => {
  const label = new Intl.DateTimeFormat(intlLocale(), {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(parseDay(day));
  return label.charAt(0).toUpperCase() + label.slice(1);
};

/** "11:00 – 12:00 · Europe/Paris"; all-day events have no zone. */
const timeAndZone = (event: EventView): string =>
  event.all_day
    ? timeRange(event)
    : `${timeRange(event)} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;

const detailLabel = "text-label text-muted uppercase";

function EventDetails(props: {
  event: EventView;
  onClose: () => void;
  onRespond: (response: string) => void;
  onEdit: () => void;
}): JSX.Element {
  const join = (url: string) =>
    joinMeeting({ url, eventId: props.event.id, title: eventTitle(props.event) }).catch(
      (failure: unknown) => showError(failure, t("Couldn't open the link.")),
    );
  return (
    <>
      <header class="flex shrink-0 items-center gap-2 px-4 pt-4">
        <h2 class={`min-w-0 flex-1 truncate ${detailLabel}`}>{t("Selected event")}</h2>
        <button
          type="button"
          aria-label={t("Close")}
          title={t("Close")}
          onClick={props.onClose}
          class={`${iconButton} size-6`}
        >
          <X size={14} />
        </button>
      </header>
      <div class="flex min-h-0 w-full flex-1 flex-col gap-4 overflow-y-auto px-4 pt-3 pb-4">
        <h3 class="text-[1.125rem] leading-snug font-semibold break-words">
          {eventTitle(props.event)}
        </h3>
        <p
          class="flex flex-col gap-0.5 border-l-2 pl-2.5"
          style={{ "border-color": eventColor(props.event) }}
        >
          <span class="text-row font-medium">{fullDay(eventDay(props.event))}</span>
          <span class="text-meta text-muted">{timeAndZone(props.event)}</span>
          <span class="text-meta text-muted">
            {[
              props.event.calendar_name,
              props.event.recurring && t("recurring"),
              !props.event.busy && t("free"),
              props.event.private && t("private"),
              props.event.declined && t("declined"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </p>
        <Show when={props.event.location}>
          <p class="flex items-center gap-1.5 text-row text-muted">
            <MapPin size={13} class="shrink-0" /> {props.event.location}
          </p>
        </Show>
        <Show when={props.event.meet}>
          {(meet) => (
            <div class="flex h-9 items-center gap-2 rounded-tile border border-border bg-elev-2 pr-1.5 pl-3">
              <Video size={14} class="shrink-0 text-accent" />
              <button
                type="button"
                title={t("Open in browser")}
                onClick={() => openExternal(meet())}
                class="min-w-0 flex-1 truncate text-left text-row hover:underline"
              >
                {meet().replace(/^https?:\/\//, "")}
              </button>
              <button
                type="button"
                aria-label={t("Copy the meeting link")}
                title={t("Copy the meeting link")}
                onClick={() =>
                  void copyText(meet()).then((copied) =>
                    showToast(copied ? t("Meeting link copied") : t("Couldn't copy")),
                  )
                }
                class={`${iconButton} size-6`}
              >
                <LinkIcon size={13} />
              </button>
            </div>
          )}
        </Show>
        <Show when={props.event.can_respond && props.event.response}>
          {(response) => (
            <fieldset class="flex flex-wrap items-center gap-1.5">
              <legend class={`mb-1.5 ${detailLabel}`}>{t("Are you going?")}</legend>
              <For each={["accepted", "tentative", "declined"]}>
                {(answer) => (
                  <button
                    type="button"
                    aria-pressed={response() === answer}
                    onClick={() => props.onRespond(answer)}
                    class={chip}
                  >
                    {t(RESPONSE_LABELS[answer] ?? answer)}
                  </button>
                )}
              </For>
            </fieldset>
          )}
        </Show>
        <Show when={props.event.attendees.length > 0}>
          <div class="flex flex-col gap-1">
            <h4 class={`mb-0.5 ${detailLabel}`}>{t("Attendees")}</h4>
            <For each={props.event.attendees}>
              {(person) => (
                <p class="flex h-9 items-center gap-2.5">
                  <Avatar name={person.name ?? person.email} size={22} />
                  <span class="min-w-0 flex-1 truncate text-row">
                    {person.is_self ? t("You") : (person.name ?? person.email)}
                  </span>
                  <span class="shrink-0 text-meta text-muted">
                    {person.organizer
                      ? t("Organizer")
                      : t(ATTENDEE_LABELS[person.response] ?? person.response)}
                  </span>
                </p>
              )}
            </For>
          </div>
        </Show>
        <Show when={props.event.description}>
          <div class="flex flex-col gap-1.5">
            <h4 class={detailLabel}>{t("Agenda")}</h4>
            <p class="text-row whitespace-pre-wrap text-muted leading-relaxed">
              {descriptionText(props.event.description ?? "")}
            </p>
          </div>
        </Show>
      </div>
      <Show when={props.event.meet || props.event.editable}>
        <footer class="flex shrink-0 gap-2 px-4 pb-4">
          <Show when={props.event.meet}>
            {(meet) => (
              <button type="button" onClick={() => join(meet())} class={`${primaryButton} flex-1`}>
                {t("Join {provider}", { provider: videoProvider(meet()) })}
              </button>
            )}
          </Show>
          <Show when={props.event.editable}>
            <button
              type="button"
              title={t("Edit")}
              onClick={() => props.onEdit()}
              class={`${secondaryButton} flex-1`}
            >
              {t("Edit")}
            </button>
          </Show>
        </footer>
      </Show>
    </>
  );
}
