import ExternalLink from "lucide-solid/icons/external-link";
import MapPin from "lucide-solid/icons/map-pin";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Show,
} from "solid-js";
import { commands, type EventView } from "../bindings";
import { AccountSwitcher, cycleAccount, type SwitchableAccount } from "../ui/AccountSwitcher";
import { Dialog } from "../ui/Dialog";
import { List } from "../ui/List";
import { Shortcut } from "../ui/Shortcut";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import {
  agendaOrder,
  dayLabel,
  eventDay,
  listDay,
  localDay,
  setEditingEvent,
  timeRange,
} from "./calendar";
import { openExternal } from "./ForgeView";
import { focusPaneIfIdle, setSettingsOpen, showToast } from "./state";

/** Keys of the agenda; listed in the help screen. */
export const CALENDAR_KEYS = [
  { keys: ["c"], title: "Nouvel événement" },
  { keys: ["e"], title: "Modifier (tes événements)" },
  { keys: ["#"], title: "Supprimer (tes événements)" },
  { keys: ["]", "["], title: "Compte suivant / précédent" },
];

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
  const [events] = createResource(
    () => ({ account: activeAccount(), version: dataVersion() }),
    ({ account }) => {
      const now = new Date();
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + DAYS_AHEAD);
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
  const needsPermission = () => (ready(accounts) ?? []).length > 0 && enabled().length === 0;
  const errors = () => (ready(accounts) ?? []).filter((entry) => entry.enabled && entry.error);

  createEffect(() => {
    if (events.state === "ready" && props.focused)
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
  });

  const [toDelete, setToDelete] = createSignal<EventView | null>(null);
  const askDelete = (event: EventView) => {
    if (event.editable) setToDelete(event);
    else showToast("Seuls tes propres événements (non récurrents) se suppriment depuis Orbit.");
  };

  const remove = async (event: EventView) => {
    setToDelete(null);
    try {
      await commands.deleteEvent(event.calendar_id, event.id);
      notifyDataChanged();
      showToast("Événement supprimé");
    } catch (failure) {
      console.error("delete_event failed", failure);
      showToast((failure as { message?: string }).message ?? "Suppression impossible.", "error");
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || (event.altKey && event.key !== "#")) return;
    if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "listbox")
      return;
    const chosen = current();
    if (event.key === "c") {
      setEditingEvent({
        day: chosen ? listDay(chosen, localDay(new Date())) : undefined,
        accountId: activeAccount() ?? undefined,
      });
    } else if (event.key === "e" && chosen) {
      if (chosen.editable) setEditingEvent({ event: chosen, calendarId: chosen.calendar_id });
      else showToast("Seuls tes propres événements (non récurrents) se modifient depuis Orbit.");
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
        aria-label="Calendrier"
        onKeyDown={onKeyDown}
        class="flex min-w-0 flex-1 flex-col border-r border-border @3xl:max-w-lg"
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
                      console.error("set_calendar_shown failed", failure),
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
          <button
            type="button"
            aria-label="Synchroniser maintenant"
            title="Synchroniser maintenant"
            onClick={() =>
              commands
                .syncCalendarNow()
                .then(() => showToast("Synchronisation lancée"))
                .catch((failure: unknown) => console.error("sync_calendar_now failed", failure))
            }
            class="ml-auto flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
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
        <div class="min-h-0 flex-1">
          <List
            items={items()}
            label="Agenda"
            rowHeight={48}
            selectedIndex={selected()}
            onSelect={(index) => {
              const event = items()[index];
              setSelectedId(event ? keyOf(event) : null);
            }}
            onOpen={(index) => {
              const event = items()[index];
              if (event?.editable) setEditingEvent({ event, calendarId: event.calendar_id });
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
                          onClick={() => setSettingsOpen(true)}
                          class="h-8 rounded-md border border-border px-3 hover:text-text"
                        >
                          Ouvrir les réglages Mail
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
        <p class="flex items-center gap-3 border-t border-border px-3 py-1.5 text-xs text-muted">
          <span class="flex items-center gap-1">
            <Shortcut keys="c" /> créer
          </span>
          <span class="flex items-center gap-1">
            <Shortcut keys="e" /> modifier
          </span>
          <span class="flex items-center gap-1">
            <Shortcut keys="#" /> supprimer
          </span>
        </p>
      </section>
      <aside aria-label="Détails" class="hidden min-w-0 flex-1 @3xl:flex">
        <Show when={current()}>{(event) => <EventDetails event={event()} />}</Show>
      </aside>
      <Dialog
        open={toDelete() !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        title="Supprimer cet événement ?"
      >
        <p class="mb-4 text-muted">« {toDelete()?.title} » disparaît aussi de Google Agenda.</p>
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
      <span
        class="h-8 w-1 shrink-0 rounded-full"
        style={{ background: props.event.color ?? "var(--accent)" }}
      />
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

function EventDetails(props: { event: EventView }): JSX.Element {
  return (
    <div class="flex w-full flex-col gap-4 p-8">
      <div class="flex items-center gap-2 text-xs text-muted">
        <span
          class="size-2 rounded-full"
          style={{ background: props.event.color ?? "var(--accent)" }}
        />
        {props.event.calendar_name}
        <Show when={props.event.recurring}> · récurrent</Show>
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
