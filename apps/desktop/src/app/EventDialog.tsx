import { createEffect, createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { Dialog } from "../ui/Dialog";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { Shortcut } from "../ui/Shortcut";
import { notifyDataChanged, ready } from "./blocks";
import { type EventForm, editingEvent, formFor, setEditingEvent, toDraft } from "./calendar";
import { showToast } from "./state";

const field =
  "h-8 rounded-md border border-border bg-bg px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none";

/** New event or edit of one's own; saved straight to Google (online only). */
export function EventDialog(): JSX.Element {
  const [calendars] = createResource(
    () => {
      const editing = editingEvent();
      return editing ? { account: editing.accountId ?? null } : false;
    },
    async ({ account }) => (await commands.calendars(account)).filter((c) => c.writable),
  );
  const [form, setForm] = createSignal<EventForm>(formFor({}, new Date()));
  const [calendarId, setCalendarId] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const update = (patch: Partial<EventForm>) => setForm({ ...form(), ...patch });

  createEffect(() => {
    const editing = editingEvent();
    if (!editing) return;
    setForm(formFor(editing, new Date()));
    setCalendarId(editing.calendarId ?? "");
    setError(null);
  });
  createEffect(() => {
    const first = ready(calendars)?.find((c) => c.primary) ?? ready(calendars)?.[0];
    if (!calendarId() && first) setCalendarId(first.id);
  });

  const close = () => setEditingEvent(null);

  const submit = async () => {
    const editing = editingEvent();
    if (!editing || saving()) return;
    if (!calendarId()) {
      setError("Aucun calendrier modifiable : connecte Google avec l'autorisation calendrier.");
      return;
    }
    setSaving(true);
    try {
      const draft = toDraft(form());
      if (editing.event) await commands.updateEvent(calendarId(), editing.event.id, draft);
      else await commands.createEvent(calendarId(), draft);
      close();
      notifyDataChanged();
      showToast(editing.event ? "Événement modifié" : "Événement créé");
    } catch (failure) {
      console.error("event save failed", failure);
      setError((failure as { message?: string }).message ?? "Enregistrement impossible.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={editingEvent() !== null}
      onOpenChange={(open) => !open && close()}
      title={editingEvent()?.event ? "Modifier l'événement" : "Nouvel événement"}
      class="max-w-lg"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void submit();
          }
        }}
        class="flex flex-col gap-2"
      >
        <input
          {...NO_TEXT_ASSIST}
          autofocus
          aria-label="Titre"
          placeholder="Titre"
          value={form().title}
          onInput={(event) => update({ title: event.currentTarget.value })}
          class={field}
        />
        <Show when={!editingEvent()?.event && (ready(calendars) ?? []).length > 1}>
          <select
            aria-label="Calendrier"
            value={calendarId()}
            onChange={(event) => setCalendarId(event.currentTarget.value)}
            class={field}
          >
            <For each={ready(calendars)}>
              {(calendar) => <option value={calendar.id}>{calendar.name}</option>}
            </For>
          </select>
        </Show>
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={form().allDay}
            onChange={(event) => update({ allDay: event.currentTarget.checked })}
            class="accent-[var(--accent)]"
          />
          Toute la journée
        </label>
        <div class="flex items-center gap-2">
          <input
            type="date"
            aria-label="Jour"
            value={form().day}
            onInput={(event) => {
              const day = event.currentTarget.value;
              // A one-day event moves whole; a longer one keeps its own end day.
              update(form().lastDay === form().day ? { day, lastDay: day } : { day });
            }}
            class={`${field} flex-1`}
          />
          <Show
            when={!form().allDay}
            fallback={
              <>
                <span class="text-xs text-muted">au</span>
                <input
                  type="date"
                  aria-label="Dernier jour"
                  value={form().lastDay}
                  onInput={(event) => update({ lastDay: event.currentTarget.value })}
                  class={`${field} flex-1`}
                />
              </>
            }
          >
            <input
              type="time"
              aria-label="Début"
              value={form().start}
              onInput={(event) => update({ start: event.currentTarget.value })}
              class={field}
            />
            <span class="text-xs text-muted">–</span>
            <input
              type="time"
              aria-label="Fin"
              value={form().end}
              onInput={(event) => update({ end: event.currentTarget.value })}
              class={field}
            />
          </Show>
        </div>
        <Show when={!form().allDay && form().lastDay !== form().day}>
          <label class="flex items-center gap-2 text-xs text-muted">
            Se termine le
            <input
              type="date"
              aria-label="Jour de fin"
              value={form().lastDay}
              onInput={(event) => update({ lastDay: event.currentTarget.value })}
              class={`${field} flex-1`}
            />
          </label>
        </Show>
        <input
          {...NO_TEXT_ASSIST}
          aria-label="Lieu"
          placeholder="Lieu"
          value={form().location}
          onInput={(event) => update({ location: event.currentTarget.value })}
          class={field}
        />
        <textarea
          aria-label="Description"
          placeholder="Description"
          rows={4}
          value={form().description}
          onInput={(event) => update({ description: event.currentTarget.value })}
          class="resize-y rounded-md border border-border bg-bg p-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none"
        />
        <p class="text-xs text-muted">Aucune invitation n'est envoyée depuis Orbit.</p>
        <Show when={error()}>
          <p role="alert" class="text-xs text-danger">
            {error()}
          </p>
        </Show>
        <div class="flex items-center justify-end gap-3 text-xs text-muted">
          <span class="flex items-center gap-1.5">
            <Shortcut keys="mod+enter" /> Enregistrer
          </span>
          <button
            type="submit"
            disabled={saving()}
            class="h-8 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
          >
            {saving() ? "Enregistrement…" : "Enregistrer"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
