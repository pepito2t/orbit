import Bell from "lucide-solid/icons/bell";
import CalendarIcon from "lucide-solid/icons/calendar";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Clock from "lucide-solid/icons/clock";
import MapPin from "lucide-solid/icons/map-pin";
import Palette from "lucide-solid/icons/palette";
import Repeat2 from "lucide-solid/icons/repeat-2";
import TextAlignStart from "lucide-solid/icons/text-align-start";
import Users from "lucide-solid/icons/users";
import Video from "lucide-solid/icons/video";
import { createEffect, createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { Spinner } from "../ui/Feedback";
import { NO_TEXT_ASSIST, smallButton } from "../ui/inputs";
import { notifyDataChanged, ready } from "./blocks";
import {
  EVENT_COLORS,
  type EventForm,
  editingEvent,
  formFor,
  guestList,
  moveStart,
  REMINDER_CHOICES,
  REPEAT_LABELS,
  type Repeat,
  reminderLabel,
  setEditingEvent,
  toDraft,
} from "./calendar";
import { errorMessage } from "./errors";
import { videoProvider } from "./meetings";
import { showToast } from "./state";

const row = "flex items-center gap-2.5";
const rowIcon = "shrink-0 text-muted";
const quietField =
  "h-8 min-w-0 flex-1 rounded-md bg-transparent px-2 text-text placeholder:text-muted hover:bg-hover focus:bg-hover focus:outline-none";
const compactField = `${quietField} flex-none`;

function reminderValue(reminders: number[] | null): string {
  if (reminders === null) return "default";
  if (reminders.length === 0) return "none";
  const [only] = reminders;
  return reminders.length === 1 && only !== undefined && REMINDER_CHOICES.includes(only)
    ? String(only)
    : "custom";
}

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
  const [moreOpen, setMoreOpen] = createSignal(false);
  const update = (patch: Partial<EventForm>) => setForm({ ...form(), ...patch });

  createEffect(() => {
    const editing = editingEvent();
    if (!editing) return;
    const initial = formFor(editing, new Date());
    setForm(initial);
    setCalendarId(editing.calendarId ?? "");
    setError(null);
    const { repeat, reminders, busy, colorId, private: hidden } = initial;
    setMoreOpen(repeat !== "none" || reminders !== null || !busy || colorId !== null || hidden);
  });
  createEffect(() => {
    const first = ready(calendars)?.find((c) => c.primary) ?? ready(calendars)?.[0];
    if (!calendarId() && first) setCalendarId(first.id);
  });

  const close = () => setEditingEvent(null);
  const calendar = () => ready(calendars)?.find((c) => c.id === calendarId());
  /** Meet links and event colors exist on Google calendars only. */
  const isGoogle = () => calendar()?.google ?? true;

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
      class="max-h-[90vh] max-w-lg overflow-y-auto p-5"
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
        class="flex flex-col gap-1"
      >
        <input
          {...NO_TEXT_ASSIST}
          autofocus
          aria-label={t("Title")}
          placeholder={t("Title")}
          value={form().title}
          onInput={(event) => update({ title: event.currentTarget.value })}
          class="mb-2 h-11 w-full rounded-md bg-transparent px-2 text-xl font-semibold tracking-tight text-text placeholder:text-muted focus:outline-none"
        />
        <Show when={!editingEvent()?.event && (ready(calendars) ?? []).length > 1}>
          <div class={row}>
            <CalendarIcon size={15} class={rowIcon} />
            <select
              aria-label={t("Calendar")}
              value={calendarId()}
              onChange={(event) => setCalendarId(event.currentTarget.value)}
              class={`${compactField} cursor-pointer`}
            >
              <For each={ready(calendars)}>
                {(calendar) => <option value={calendar.id}>{calendar.name}</option>}
              </For>
            </select>
          </div>
        </Show>
        <div class={`${row} flex-wrap`}>
          <Clock size={15} class={rowIcon} />
          <input
            type="date"
            aria-label={t("Day")}
            value={form().day}
            onInput={(event) => {
              const day = event.currentTarget.value;
              if (!form().allDay) return setForm(moveStart(form(), { day }));
              // A one-day event moves whole; a longer one keeps its own end day.
              update(form().lastDay === form().day ? { day, lastDay: day } : { day });
            }}
            class={compactField}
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
                  class={compactField}
                />
              </>
            }
          >
            <input
              type="time"
              aria-label={t("Start")}
              value={form().start}
              onInput={(event) => setForm(moveStart(form(), { start: event.currentTarget.value }))}
              class={compactField}
            />
            <span class="text-xs text-muted">–</span>
            <input
              type="time"
              aria-label={t("End")}
              value={form().end}
              onInput={(event) => update({ end: event.currentTarget.value })}
              class={compactField}
            />
          </Show>
          <label class="ml-auto flex shrink-0 items-center gap-1.5 text-xs text-muted">
            <input
              type="checkbox"
              checked={form().allDay}
              onChange={(event) => update({ allDay: event.currentTarget.checked })}
              class="accent-[var(--accent)]"
            />
            {t("All day")}
          </label>
        </div>
        <Show when={!form().allDay && form().lastDay !== form().day}>
          <label class={`${row} pl-[1.625rem] text-xs text-muted`}>
            {t("Ends on")}
            <input
              type="date"
              aria-label={t("End day")}
              value={form().lastDay}
              onInput={(event) => update({ lastDay: event.currentTarget.value })}
              class={compactField}
            />
          </label>
        </Show>
        <div class={row}>
          <MapPin size={15} class={rowIcon} />
          <input
            {...NO_TEXT_ASSIST}
            aria-label={t("Location")}
            placeholder={t("Location")}
            value={form().location}
            onInput={(event) => update({ location: event.currentTarget.value })}
            class={quietField}
          />
        </div>
        <div class={row}>
          <Users size={15} class={rowIcon} />
          <input
            {...NO_TEXT_ASSIST}
            aria-label={t("Guests")}
            placeholder={t("Guests: email addresses separated by commas")}
            value={form().guests}
            onInput={(event) => update({ guests: event.currentTarget.value })}
            class={quietField}
          />
        </div>
        <Show when={guestList(form().guests).length > 0 && calendar()?.microsoft}>
          <p class="pl-[1.625rem] text-xs text-muted">
            {t("Outlook emails the guests about every change.")}
          </p>
        </Show>
        <Show when={guestList(form().guests).length > 0 && !calendar()?.microsoft}>
          <label class="flex items-center gap-2 pl-[1.625rem] text-xs text-muted">
            <input
              type="checkbox"
              checked={form().notify}
              onChange={(event) => update({ notify: event.currentTarget.checked })}
              class="accent-[var(--accent)]"
            />
            {t("Email the invitation to guests")}
          </label>
        </Show>
        <Show when={isGoogle() || calendar()?.teams}>
          <div class={`${row} min-h-8`}>
            <Video size={15} class={rowIcon} />
            <Show
              when={editingEvent()?.event?.meet}
              fallback={
                <label class="flex items-center gap-2 px-2 text-sm text-muted">
                  <input
                    type="checkbox"
                    checked={form().addMeet}
                    onChange={(event) => update({ addMeet: event.currentTarget.checked })}
                    class="accent-[var(--accent)]"
                  />
                  {isGoogle()
                    ? t("Add a Google Meet video call")
                    : t("Add a Microsoft Teams video call")}
                </label>
              }
            >
              {(meet) => (
                <p class="truncate px-2 text-xs text-muted">
                  {t("{provider}: {link}", { provider: videoProvider(meet()), link: meet() })}
                </p>
              )}
            </Show>
          </div>
        </Show>
        <div class="flex items-start gap-2.5">
          <TextAlignStart size={15} class={`${rowIcon} mt-2.5`} />
          <textarea
            aria-label={t("Description")}
            placeholder={t("Description")}
            rows={3}
            value={form().description}
            onInput={(event) => update({ description: event.currentTarget.value })}
            class="min-w-0 flex-1 resize-y rounded-md bg-transparent px-2 py-1.5 text-text placeholder:text-muted hover:bg-hover focus:bg-hover focus:outline-none"
          />
        </div>
        <button
          type="button"
          aria-expanded={moreOpen()}
          onClick={() => setMoreOpen(!moreOpen())}
          class="mt-1 flex w-fit items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted hover:text-text"
        >
          <ChevronRight size={13} classList={{ "rotate-90": moreOpen() }} />
          {t("More options")}
        </button>
        <Show when={moreOpen()}>
          <Show when={editingEvent()?.scope !== "occurrence" || !editingEvent()?.event?.recurring}>
            <div class={row}>
              <Repeat2 size={15} class={rowIcon} />
              <select
                aria-label={t("Repeat")}
                value={form().repeat}
                onChange={(event) => update({ repeat: event.currentTarget.value as Repeat })}
                class={`${compactField} cursor-pointer`}
              >
                <For each={Object.entries(REPEAT_LABELS)}>
                  {([value, label]) => (
                    <Show when={value !== "custom" || form().rule}>
                      <option value={value}>{t(label)}</option>
                    </Show>
                  )}
                </For>
              </select>
            </div>
          </Show>
          <div class={row}>
            <Bell size={15} class={rowIcon} />
            <select
              aria-label={t("Reminders")}
              value={reminderValue(form().reminders)}
              onChange={(event) => {
                const choice = event.currentTarget.value;
                if (choice === "custom") return;
                update({
                  reminders:
                    choice === "default" ? null : choice === "none" ? [] : [Number(choice)],
                });
              }}
              class={`${compactField} cursor-pointer`}
            >
              <option value="default">{t("Default")}</option>
              <option value="none">{t("No reminder")}</option>
              <For each={REMINDER_CHOICES}>
                {(minutes) => <option value={String(minutes)}>{reminderLabel(minutes)}</option>}
              </For>
              <Show when={reminderValue(form().reminders) === "custom"}>
                <option value="custom">
                  {(form().reminders ?? []).map(reminderLabel).join(", ")}
                </option>
              </Show>
            </select>
          </div>
          <div class={`${row} pl-[1.625rem]`}>
            <select
              aria-label={t("Availability")}
              value={form().busy ? "busy" : "free"}
              onChange={(event) => update({ busy: event.currentTarget.value === "busy" })}
              class={`${compactField} cursor-pointer`}
            >
              <option value="busy">{t("Busy")}</option>
              <option value="free">{t("Free")}</option>
            </select>
            <select
              aria-label={t("Visibility")}
              value={form().private ? "private" : "default"}
              onChange={(event) => update({ private: event.currentTarget.value === "private" })}
              class={`${compactField} cursor-pointer`}
            >
              <option value="default">{t("Default visibility")}</option>
              <option value="private">{t("Private")}</option>
            </select>
          </div>
          <fieldset class={`${row} min-h-8`} hidden={!isGoogle()}>
            <legend class="sr-only">{t("Color")}</legend>
            <Palette size={15} class={rowIcon} />
            <div class="flex flex-wrap items-center gap-1.5 px-2">
              <button
                type="button"
                aria-pressed={form().colorId === null}
                aria-label={t("Calendar color")}
                title={t("Calendar color")}
                onClick={() => update({ colorId: null })}
                class="size-4 rounded-full border border-border aria-pressed:ring-2 aria-pressed:ring-accent"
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
                    class="size-4 rounded-full aria-pressed:ring-2 aria-pressed:ring-accent aria-pressed:ring-offset-1 aria-pressed:ring-offset-bg"
                  />
                )}
              </For>
            </div>
          </fieldset>
        </Show>
        <Show when={error()}>
          <p role="alert" class="text-xs text-danger">
            {error()}
          </p>
        </Show>
        <div class="mt-3 flex items-center justify-end gap-2">
          <button type="button" onClick={close} class={`${smallButton} h-8 px-3 text-sm`}>
            {t("Cancel")}
          </button>
          <button
            type="submit"
            disabled={saving()}
            class="inline-flex h-8 items-center gap-2 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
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
