import ExternalLink from "lucide-solid/icons/external-link";
import MapPin from "lucide-solid/icons/map-pin";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import Video from "lucide-solid/icons/video";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Show,
} from "solid-js";
import { commands, type EventScope, type EventView } from "../bindings";
import { AccountSwitcher, cycleAccount, type SwitchableAccount } from "../ui/AccountSwitcher";
import { Dialog } from "../ui/Dialog";
import { List } from "../ui/List";
import { Shortcut } from "../ui/Shortcut";
import { openApps } from "./AppsSettings";
import { dataVersion, loadState, notifyDataChanged, ready } from "./blocks";
import { CalendarWeek, weekIsSynced, weekStart } from "./CalendarWeek";
import {
  agendaOrder,
  dayLabel,
  eventColor,
  eventDay,
  listDay,
  localDay,
  setEditingEvent,
  timeRange,
} from "./calendar";
import { errorMessage } from "./errors";
import { openExternal } from "./ForgeView";
import { focusPaneIfIdle, showError, showToast } from "./state";

/** Keys of the agenda; listed in the help screen. */
export const CALENDAR_KEYS = [
  { keys: ["c"], title: "Nouvel événement" },
  { keys: ["e"], title: "Modifier (tes événements)" },
  { keys: ["#"], title: "Supprimer (tes événements)" },
  { keys: ["]", "["], title: "Compte suivant / précédent" },
  { keys: ["w"], title: "Agenda / Semaine" },
  { keys: ["←", "→"], title: "Semaine précédente / suivante (vue Semaine)" },
  { keys: ["y", "m", "n"], title: "Répondre oui / peut-être / non à une invitation" },
];

const VIEW_KEY = "orbit.calendar.view";
const RESPONSE_LABELS: Record<string, string> = {
  accepted: "Oui",
  tentative: "Peut-être",
  declined: "Non",
  needsAction: "Pas répondu",
};

const ACCOUNT_KEY = "orbit.calendar.account";
const DAYS_AHEAD = 30;

const chip =
  "flex h-6 items-center gap-1.5 rounded-full border border-border px-2 text-xs text-muted hover:text-text aria-pressed:border-accent aria-pressed:text-text";

export function CalendarView(props: { paneIndex: number; focused: boolean }): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.calendarAccounts());
  const [account, setAccountState] = createSignal<string | null>(localStorage.getItem(ACCOUNT_KEY));
  const setAccount = (id: string | null) => {
    setAccountState(id);
    if (id) localStorage.setItem(ACCOUNT_KEY, id);
    else localStorage.removeItem(ACCOUNT_KEY);
  };
  const enabled = () => (ready(accounts) ?? []).filter((entry) => entry.enabled);
  const switchable = (): SwitchableAccount[] =>
    enabled().map((entry) => ({
      id: entry.account_id,
      name: entry.name,
      detail: entry.email,
      avatar: entry.avatar,
    }));
  const activeAccount = () =>
    switchable().some((entry) => entry.id === account()) ? account() : null;

  const [calendars] = createResource(
    () => ({ account: activeAccount(), version: dataVersion() }),
    ({ account }) => commands.calendars(account),
  );
  const [view, setViewState] = createSignal<"agenda" | "week">(
    localStorage.getItem(VIEW_KEY) === "week" ? "week" : "agenda",
  );
  let root: HTMLElement | undefined;
  /** Switching view moves the focus with it, so the keys keep working. */
  const setView = (next: "agenda" | "week") => {
    setViewState(next);
    localStorage.setItem(VIEW_KEY, next);
    queueMicrotask(() =>
      root
        ?.querySelector<HTMLElement>(next === "week" ? "[data-week]" : '[role="listbox"]')
        ?.focus(),
    );
  };
  const [week, setWeek] = createSignal(weekStart(new Date()));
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
    () => ({ account: activeAccount(), version: dataVersion(), view: view(), week: week() }),
    ({ account, view, week }) => {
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
  // Two accounts invited to one meeting share its id: tell them apart by calendar.
  const keyOf = (event: EventView) => `${event.calendar_id}/${event.id}`;
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const selected = createMemo(() => {
    const index = items().findIndex((event) => keyOf(event) === selectedId());
    return index === -1 ? 0 : index;
  });
  const current = () => items()[selected()];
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
        event.response ? "Invitation : réponds avec y / m / n." : "Calendrier en lecture seule.",
      );
      return;
    }
    withScope(event, "Modifier", (scope) => {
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
          showToast(errorMessage(failure, "Série introuvable."), "error"),
        );
    });
  };
  const respond = (event: EventView, response: string) => {
    if (!event.response) {
      showToast("Ce n'est pas une invitation.");
      return;
    }
    withScope(event, RESPONSE_LABELS[response] ?? "Répondre", (scope) => {
      commands
        .respondEvent(event.calendar_id, event.id, response, scope)
        .then(() => {
          notifyDataChanged();
          showToast(`Réponse envoyée : ${RESPONSE_LABELS[response]}`, "success");
        })
        .catch((failure: unknown) =>
          showToast(errorMessage(failure, "Réponse impossible."), "error"),
        );
    });
  };
  const needsPermission = () => (ready(accounts) ?? []).length > 0 && enabled().length === 0;
  const errors = () => (ready(accounts) ?? []).filter((entry) => entry.enabled && entry.error);

  createEffect(() => {
    if (events.state === "ready" && props.focused)
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
  });

  const [toDelete, setToDelete] = createSignal<EventView | null>(null);
  const [deleteScope, setDeleteScope] = createSignal<EventScope>("occurrence");
  const [notifyGuests, setNotifyGuests] = createSignal(true);
  const askDelete = (event: EventView) => {
    if (!event.editable) {
      showToast(
        "Seuls tes propres événements se suppriment ; pour une invitation, réponds non (n).",
      );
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
      showToast("Événement supprimé", "success");
    } catch (failure) {
      console.error("delete_event failed", failure);
      showToast(errorMessage(failure, "Suppression impossible."), "error");
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || (event.altKey && event.key !== "#")) return;
    if (!(event.target instanceof HTMLElement) || event.target.closest("input, textarea, select"))
      return;
    if (view() === "agenda" && event.target.getAttribute("role") !== "listbox") return;
    const chosen = current();
    if (event.key === "c") {
      setEditingEvent({
        day: chosen ? listDay(chosen, localDay(new Date())) : undefined,
        accountId: activeAccount() ?? undefined,
      });
    } else if (event.key === "e" && chosen) {
      edit(chosen);
    } else if (event.key === "w") {
      setView(view() === "week" ? "agenda" : "week");
    } else if (view() === "week" && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      moveWeek(event.key === "ArrowLeft" ? -1 : 1);
    } else if (view() === "week" && ["j", "k", "ArrowDown", "ArrowUp"].includes(event.key)) {
      const step = event.key === "j" || event.key === "ArrowDown" ? 1 : -1;
      const next = items()[Math.min(Math.max(selected() + step, 0), items().length - 1)];
      if (next) setSelectedId(keyOf(next));
    } else if (view() === "week" && event.key === "Enter" && chosen) {
      edit(chosen);
    } else if ((event.key === "y" || event.key === "m" || event.key === "n") && chosen?.response) {
      respond(chosen, { y: "accepted", m: "tentative", n: "declined" }[event.key] as string);
    } else if ((event.key === "#" || event.key === "Backspace") && chosen) {
      askDelete(chosen);
    } else if (event.key === "]" || event.key === "[") {
      setAccount(cycleAccount(switchable(), activeAccount(), event.key === "]" ? 1 : -1));
    } else {
      return;
    }
    event.preventDefault();
  };

  return (
    <div class="flex h-full min-h-0">
      <section
        ref={root}
        aria-label="Calendrier"
        onKeyDown={onKeyDown}
        class="flex min-w-0 flex-1 flex-col border-r border-border"
        classList={{ "@3xl:max-w-lg": view() === "agenda" }}
      >
        <Show when={switchable().length > 1}>
          <div class="border-b border-border px-3 py-2">
            <AccountSwitcher
              accounts={switchable()}
              selected={activeAccount()}
              onSelect={setAccount}
              label="Comptes Google"
            />
          </div>
        </Show>
        <div
          role="toolbar"
          aria-label="Calendriers"
          class="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2"
        >
          <For each={ready(calendars)}>
            {(calendar) => (
              <button
                type="button"
                aria-pressed={calendar.selected}
                title={calendar.selected ? "Masquer" : "Afficher"}
                onClick={() =>
                  commands
                    .setCalendarShown(calendar.id, !calendar.selected)
                    .then(notifyDataChanged)
                    .catch((failure: unknown) =>
                      showError(failure, "Impossible de changer ce calendrier."),
                    )
                }
                class={chip}
              >
                <span
                  class="size-2 rounded-full"
                  style={{ background: calendar.color ?? "var(--accent)" }}
                />
                {calendar.name}
              </button>
            )}
          </For>
          <div class="ml-auto flex items-center gap-1">
            <Show when={view() === "week"}>
              <Show when={!canMoveWeek(-1) || !canMoveWeek(1)}>
                <span class="text-xs text-muted">Synchronisé de J-7 à J+60</span>
              </Show>
              <button
                type="button"
                aria-label="Semaine précédente"
                disabled={!canMoveWeek(-1)}
                onClick={() => moveWeek(-1)}
                class={`${chip} disabled:opacity-40`}
              >
                ←
              </button>
              <button type="button" onClick={() => setWeek(weekStart(new Date()))} class={chip}>
                Aujourd'hui
              </button>
              <button
                type="button"
                aria-label="Semaine suivante"
                disabled={!canMoveWeek(1)}
                onClick={() => moveWeek(1)}
                class={`${chip} disabled:opacity-40`}
              >
                →
              </button>
            </Show>
            <button
              type="button"
              aria-pressed={view() === "agenda"}
              onClick={() => setView("agenda")}
              class={chip}
            >
              Agenda
            </button>
            <button
              type="button"
              aria-pressed={view() === "week"}
              onClick={() => setView("week")}
              class={chip}
            >
              Semaine
            </button>
          </div>
          <button
            type="button"
            aria-label="Synchroniser maintenant"
            title="Synchroniser maintenant"
            onClick={() =>
              commands
                .syncCalendarNow()
                .then(() => showToast("Synchronisation lancée"))
                .catch((failure: unknown) => showError(failure, "Synchronisation impossible."))
            }
            class="flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
          >
            <RefreshCw size={13} />
          </button>
        </div>
        <For each={errors()}>
          {(entry) => (
            <p role="alert" class="border-b border-border px-3 py-1.5 text-xs text-danger">
              {entry.email} : {entry.error}
            </p>
          )}
        </For>
        <Show when={view() === "week"}>
          <CalendarWeek
            events={ready(events) ?? []}
            start={week()}
            selectedKey={current() ? keyOf(current() as EventView) : null}
            keyOf={keyOf}
            onSelect={(event) => setSelectedId(keyOf(event))}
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
            label="Agenda"
            rowHeight={48}
            selectedIndex={selected()}
            onSelect={(index) => {
              const event = items()[index];
              setSelectedId(event ? keyOf(event) : null);
            }}
            onOpen={(index) => {
              const event = items()[index];
              if (event) edit(event);
            }}
            sectionOf={(event) => dayLabel(listDay(event, localDay(new Date())), new Date())}
            empty={
              <Show when={events.state === "ready" && accounts.state === "ready"}>
                <div class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted">
                  <Show
                    when={(ready(accounts) ?? []).length > 0 && !needsPermission()}
                    fallback={
                      <>
                        <p>
                          {needsPermission()
                            ? "Reconnecte ton compte Google pour autoriser le calendrier."
                            : "Connecte un compte Google pour voir ton agenda."}
                        </p>
                        <button
                          type="button"
                          onClick={() => openApps("google")}
                          class="h-8 rounded-md border border-border px-3 hover:text-text"
                        >
                          Ouvrir Google dans Apps
                        </button>
                      </>
                    }
                  >
                    <p>Rien de prévu ces {DAYS_AHEAD} prochains jours.</p>
                    <p class="flex items-center gap-1">
                      <Shortcut keys="c" /> pour créer
                    </p>
                  </Show>
                </div>
              </Show>
            }
            renderRow={(event) => <EventRow event={event} />}
          />
        </div>
        <Show when={(ready(accounts) ?? []).length > 0 && !needsPermission()}>
          <p class="flex items-center gap-3 border-t border-border px-3 py-1.5 text-xs text-muted">
            <span class="flex items-center gap-1">
              <Shortcut keys="c" /> créer
            </span>
            <Show when={items().length > 0}>
              <span class="flex items-center gap-1">
                <Shortcut keys="e" /> modifier
              </span>
              <span class="flex items-center gap-1">
                <Shortcut keys="#" /> supprimer
              </span>
            </Show>
          </p>
        </Show>
      </section>
      <aside aria-label="Détails" class="hidden min-w-0 flex-1 @3xl:flex">
        <Show when={current()}>
          {(event) => (
            <EventDetails event={event()} onRespond={(response) => respond(event(), response)} />
          )}
        </Show>
      </aside>
      <Dialog
        open={scopeAsk() !== null}
        onOpenChange={(open) => !open && setScopeAsk(null)}
        title={`${scopeAsk()?.title ?? ""} : événement récurrent`}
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
            class="h-8 rounded-md border border-border px-3 hover:text-text"
          >
            Cette occurrence
          </button>
          <button
            type="button"
            onClick={() => {
              const ask = scopeAsk();
              setScopeAsk(null);
              ask?.then("series");
            }}
            class="h-8 rounded-md bg-accent px-3 text-accent-contrast"
          >
            Toute la série
          </button>
        </div>
      </Dialog>
      <Dialog
        open={toDelete() !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        title="Supprimer cet événement ?"
      >
        <p class="mb-3 text-muted">« {toDelete()?.title} » disparaît aussi de Google Agenda.</p>
        <Show when={toDelete()?.recurring}>
          <fieldset class="mb-3 flex gap-1.5">
            <legend class="sr-only">Portée</legend>
            <button
              type="button"
              aria-pressed={deleteScope() === "occurrence"}
              onClick={() => setDeleteScope("occurrence")}
              class={chip}
            >
              Cette occurrence
            </button>
            <button
              type="button"
              aria-pressed={deleteScope() === "series"}
              onClick={() => setDeleteScope("series")}
              class={chip}
            >
              Toute la série
            </button>
          </fieldset>
        </Show>
        <Show when={(toDelete()?.attendees.length ?? 0) > 0}>
          <label class="mb-3 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={notifyGuests()}
              onChange={(event) => setNotifyGuests(event.currentTarget.checked)}
            />
            Prévenir les invités de l'annulation
          </label>
        </Show>
        <div class="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setToDelete(null)}
            class="h-8 rounded-md border border-border px-3 text-muted hover:text-text"
          >
            Annuler
          </button>
          <button
            type="button"
            autofocus
            onClick={() => {
              const event = toDelete();
              if (event) void remove(event);
            }}
            class="h-8 rounded-md bg-danger px-3 text-accent-contrast"
          >
            Supprimer
          </button>
        </div>
      </Dialog>
    </div>
  );
}

function EventRow(props: { event: EventView }): JSX.Element {
  return (
    <div
      class="flex w-full min-w-0 items-center gap-3 py-1"
      classList={{ "opacity-50": props.event.declined }}
    >
      <span class="h-8 w-1 shrink-0 rounded-full" style={{ background: eventColor(props.event) }} />
      <span class="w-24 shrink-0 text-xs text-muted tabular-nums">{timeRange(props.event)}</span>
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="truncate" classList={{ "line-through": props.event.declined }}>
          {props.event.title || "(sans titre)"}
        </span>
        <Show when={props.event.location}>
          <span class="truncate text-xs text-muted">{props.event.location}</span>
        </Show>
      </div>
    </div>
  );
}

function EventDetails(props: {
  event: EventView;
  onRespond: (response: string) => void;
}): JSX.Element {
  return (
    <div class="flex w-full flex-col gap-4 p-8">
      <div class="flex items-center gap-2 text-xs text-muted">
        <span
          class="size-2 rounded-full"
          style={{ background: props.event.color ?? "var(--accent)" }}
        />
        {props.event.calendar_name}
        <Show when={props.event.recurring}> · récurrent</Show>
        <Show when={!props.event.busy}> · disponible</Show>
        <Show when={props.event.private}> · privé</Show>
        <Show when={props.event.declined}> · refusé</Show>
      </div>
      <h2 class="text-xl font-semibold tracking-tight">{props.event.title || "(sans titre)"}</h2>
      <p class="text-sm">
        {dayLabel(eventDay(props.event), new Date())} · {timeRange(props.event)}
      </p>
      <Show when={props.event.location}>
        <p class="flex items-center gap-1.5 text-sm text-muted">
          <MapPin size={13} /> {props.event.location}
        </p>
      </Show>
      <Show when={props.event.meet}>
        {(meet) => (
          <button
            type="button"
            onClick={() => openExternal(meet())}
            class="inline-flex h-8 w-fit items-center gap-2 rounded-md bg-accent px-3 text-sm text-accent-contrast"
          >
            <Video size={14} /> Rejoindre Google Meet
          </button>
        )}
      </Show>
      <Show when={props.event.response}>
        {(response) => (
          <fieldset class="flex flex-wrap items-center gap-1.5">
            <legend class="mb-1 text-xs text-muted">Tu participes ?</legend>
            <For each={["accepted", "tentative", "declined"]}>
              {(answer) => (
                <button
                  type="button"
                  aria-pressed={response() === answer}
                  onClick={() => props.onRespond(answer)}
                  class={chip}
                >
                  {RESPONSE_LABELS[answer]}{" "}
                  <Shortcut
                    keys={answer === "accepted" ? "y" : answer === "tentative" ? "m" : "n"}
                  />
                </button>
              )}
            </For>
          </fieldset>
        )}
      </Show>
      <Show when={props.event.attendees.length > 0}>
        <div class="flex flex-col gap-1 text-sm">
          <p class="text-xs text-muted">{props.event.attendees.length} participants</p>
          <For each={props.event.attendees}>
            {(person) => (
              <p class="flex items-center gap-2">
                <span class="truncate">{person.name ?? person.email}</span>
                <Show when={person.organizer}>
                  <span class="text-xs text-muted">organisateur</span>
                </Show>
                <span
                  class="ml-auto shrink-0 text-xs"
                  classList={{
                    "text-accent": person.response === "accepted",
                    "text-danger": person.response === "declined",
                    "text-muted": person.response !== "accepted" && person.response !== "declined",
                  }}
                >
                  {RESPONSE_LABELS[person.response] ?? person.response}
                </span>
              </p>
            )}
          </For>
        </div>
      </Show>
      <Show when={props.event.description}>
        <p class="whitespace-pre-wrap leading-relaxed">{props.event.description}</p>
      </Show>
      <div class="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
        <Show when={props.event.editable}>
          <span class="flex items-center gap-1.5">
            <Shortcut keys="e" /> Modifier
          </span>
        </Show>
        <Show when={props.event.link}>
          {(link) => (
            <button
              type="button"
              onClick={() => openExternal(link())}
              class="flex items-center gap-1 hover:text-text"
            >
              <ExternalLink size={12} /> Ouvrir dans Google Agenda
            </button>
          )}
        </Show>
      </div>
    </div>
  );
}
