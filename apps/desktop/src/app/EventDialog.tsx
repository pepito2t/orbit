import { createEffect, createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { Spinner } from "../ui/Feedback";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { Shortcut } from "../ui/Shortcut";
import { notifyDataChanged, ready } from "./blocks";
import {
  EVENT_COLORS,
  type EventForm,
  editingEvent,
  formFor,
  guestList,
  REMINDER_CHOICES,
  REPEAT_LABELS,
  type Repeat,
  reminderLabel,
  setEditingEvent,
  toDraft,
} from "./calendar";
import { errorMessage } from "./errors";
import { showToast } from "./state";

const chip =
  "h-6 rounded-full border border-border px-2 text-xs text-muted hover:text-text aria-pressed:border-accent aria-pressed:text-text";
const field =
  "h-8 rounded-md border border-border bg-bg px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none";

/** New event or edit of one's own; saved straight to the calendar server (online only). */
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
  /** Meet links and event colors exist on Google calendars only. */
  const isGoogle = () => ready(calendars)?.find((c) => c.id === calendarId())?.google ?? true;

  const submit = async () => {
    const editing = editingEvent();
    if (!editing || saving()) return;
    if (!calendarId()) {
      setError(t("No editable calendar: connect one in Settings › Apps."));
      return;
    }
    setSaving(true);
    try {
      const draft = toDraft(form());
      if (editing.event) {
        await commands.updateEvent(
          calendarId(),
          editing.occurrenceId ?? editing.event.id,
          draft,
          editing.scope ?? "occurrence",
        );
      } else await commands.createEvent(calendarId(), draft);
      close();
      notifyDataChanged();
      showToast(editing.event ? t("Event updated") : t("Event created"), "success");
    } catch (failure) {
      console.error("event save failed", failure);
      setError(errorMessage(failure, t("Couldn't save.")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={editingEvent() !== null}
      onOpenChange={(open) => !open && close()}
      title={
        editingEvent()?.scope === "series"
          ? t("Edit whole series")
          : editingEvent()?.event
            ? t("Edit event")
            : t("New event")
      }
      class="max-h-[90vh] max-w-lg overflow-y-auto p-4"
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
          aria-label={t("Title")}
          placeholder={t("Title")}
          value={form().title}
          onInput={(event) => update({ title: event.currentTarget.value })}
          class={field}
        />
        <Show when={!editingEvent()?.event && (ready(calendars) ?? []).length > 1}>
          <select
            aria-label={t("Calendar")}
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
          {t("All day")}
        </label>
        <div class="flex items-center gap-2">
          <input
            type="date"
            aria-label={t("Day")}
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
                <span class="text-xs text-muted">{t("to")}</span>
                <input
                  type="date"
                  aria-label={t("Last day")}
                  value={form().lastDay}
                  onInput={(event) => update({ lastDay: event.currentTarget.value })}
                  class={`${field} flex-1`}
                />
              </>
            }
          >
            <input
              type="time"
              aria-label={t("Start")}
              value={form().start}
              onInput={(event) => update({ start: event.currentTarget.value })}
              class={field}
            />
            <span class="text-xs text-muted">–</span>
            <input
              type="time"
              aria-label={t("End")}
              value={form().end}
              onInput={(event) => update({ end: event.currentTarget.value })}
              class={field}
            />
          </Show>
        </div>
        <Show when={!form().allDay && form().lastDay !== form().day}>
          <label class="flex items-center gap-2 text-xs text-muted">
            {t("Ends on")}
            <input
              type="date"
              aria-label={t("End day")}
              value={form().lastDay}
              onInput={(event) => update({ lastDay: event.currentTarget.value })}
              class={`${field} flex-1`}
            />
          </label>
        </Show>
        <input
          {...NO_TEXT_ASSIST}
          aria-label={t("Location")}
          placeholder={t("Location")}
          value={form().location}
          onInput={(event) => update({ location: event.currentTarget.value })}
          class={field}
        />
        <textarea
          aria-label={t("Description")}
          placeholder={t("Description")}
          rows={4}
          value={form().description}
          onInput={(event) => update({ description: event.currentTarget.value })}
          class="resize-y rounded-md border border-border bg-bg p-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none"
        />
        <input
          {...NO_TEXT_ASSIST}
          aria-label={t("Guests")}
          placeholder={t("Guests: email addresses separated by commas")}
          value={form().guests}
          onInput={(event) => update({ guests: event.currentTarget.value })}
          class={field}
        />
        <Show when={guestList(form().guests).length > 0}>
          <label class="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form().notify}
              onChange={(event) => update({ notify: event.currentTarget.checked })}
              class="accent-[var(--accent)]"
            />
            {t("Email the invitation to guests")}
          </label>
        </Show>
        <Show when={isGoogle()}>
          <Show
            when={editingEvent()?.event?.meet}
            fallback={
              <label class="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form().addMeet}
                  onChange={(event) => update({ addMeet: event.currentTarget.checked })}
                  class="accent-[var(--accent)]"
                />
                {t("Add a Google Meet video call")}
              </label>
            }
          >
            {(meet) => (
              <p class="truncate text-xs text-muted">
                {t("Google Meet: {link}", { link: meet() })}
              </p>
            )}
          </Show>
        </Show>
        <Show when={editingEvent()?.scope !== "occurrence" || !editingEvent()?.event?.recurring}>
          <select
            aria-label={t("Repeat")}
            value={form().repeat}
            onChange={(event) => update({ repeat: event.currentTarget.value as Repeat })}
            class={field}
          >
            <For each={Object.entries(REPEAT_LABELS)}>
              {([value, label]) => (
                <Show when={value !== "custom" || form().rule}>
                  <option value={value}>{t(label)}</option>
                </Show>
              )}
            </For>
          </select>
        </Show>
        <fieldset class="flex flex-wrap items-center gap-1.5">
          <legend class="mb-1 text-xs text-muted">{t("Reminders")}</legend>
          <button
            type="button"
            aria-pressed={form().reminders === null}
            onClick={() => update({ reminders: null })}
            class={chip}
          >
            {t("Default")}
          </button>
          <For each={REMINDER_CHOICES}>
            {(minutes) => (
              <button
                type="button"
                aria-pressed={form().reminders?.includes(minutes) ?? false}
                onClick={() => {
                  const current = form().reminders ?? [];
                  const next = current.includes(minutes)
                    ? current.filter((value) => value !== minutes)
                    : [...current, minutes].sort((a, b) => a - b).slice(0, 5);
                  update({ reminders: next });
                }}
                class={chip}
              >
                {reminderLabel(minutes)}
              </button>
            )}
          </For>
        </fieldset>
        <div class="flex flex-wrap items-center gap-3 text-sm">
          <select
            aria-label={t("Availability")}
            value={form().busy ? "busy" : "free"}
            onChange={(event) => update({ busy: event.currentTarget.value === "busy" })}
            class={field}
          >
            <option value="busy">{t("Busy")}</option>
            <option value="free">{t("Free")}</option>
          </select>
          <select
            aria-label={t("Visibility")}
            value={form().private ? "private" : "default"}
            onChange={(event) => update({ private: event.currentTarget.value === "private" })}
            class={field}
          >
            <option value="default">{t("Default visibility")}</option>
            <option value="private">{t("Private")}</option>
          </select>
        </div>
        <fieldset class="flex flex-wrap items-center gap-1.5" hidden={!isGoogle()}>
          <legend class="mb-1 text-xs text-muted">{t("Color")}</legend>
          <button
            type="button"
            aria-pressed={form().colorId === null}
            aria-label={t("Calendar color")}
            title={t("Calendar color")}
            onClick={() => update({ colorId: null })}
            class="size-5 rounded-full border border-border aria-pressed:ring-2 aria-pressed:ring-accent"
          />
          <For each={Object.entries(EVENT_COLORS)}>
            {([id, color]) => (
              <button
                type="button"
                aria-pressed={form().colorId === id}
                aria-label={t(color.name)}
                title={t(color.name)}
                onClick={() => update({ colorId: id })}
                style={{ background: color.hex }}
                class="size-5 rounded-full aria-pressed:ring-2 aria-pressed:ring-accent aria-pressed:ring-offset-1"
              />
            )}
          </For>
        </fieldset>
        <Show when={error()}>
          <p role="alert" class="text-xs text-danger">
            {error()}
          </p>
        </Show>
        <div class="flex items-center justify-end gap-3 text-xs text-muted">
          <span class="flex items-center gap-1.5">
            <Shortcut keys="mod+enter" /> {t("Save")}
          </span>
          <button
            type="submit"
            disabled={saving()}
            class="h-8 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
          >
            {saving() ? (
              <>
                <Spinner /> {t("Saving…")}
              </>
            ) : (
              t("Save")
            )}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
