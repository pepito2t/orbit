import { createSignal, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { smallButton } from "../ui/inputs";
import { notifyDataChanged } from "./blocks";
import { type Snoozable, setSnoozing, snoozing } from "./mail";
import { formatWhen, nextMondayAt, todayAt, tomorrowAt } from "./reminders";
import { pushUndo, showError } from "./state";

/** Snoozes (or, with `null`, brings back) a conversation; undo restores what it was. */
async function snooze(thread: Snoozable, until: Date | null): Promise<boolean> {
  try {
    await commands.snoozeMailThread(thread.id, until?.toISOString() ?? null);
  } catch (failure) {
    showError(failure, t("Couldn't snooze."));
    return false;
  }
  notifyDataChanged();
  pushUndo({
    label: until ? t("Snoozed until {time}", { time: formatWhen(until) }) : t("Back in the inbox"),
    undo: () =>
      commands.snoozeMailThread(thread.id, thread.snoozed_until ?? null).then(notifyDataChanged),
  });
  return true;
}

/** Snooze: quick picks, a date and time of one's choosing, or back now when already snoozed.
 * Mounted once; `setSnoozing` opens it. */
export function MailSnoozeDialog(): JSX.Element {
  const [custom, setCustom] = createSignal("");
  const picks = (): { label: string; at: Date }[] => {
    const evening = todayAt(18);
    return [
      ...(evening ? [{ label: t("This evening, 18:00"), at: evening }] : []),
      { label: t("Tomorrow, 9:00"), at: tomorrowAt(9) },
      { label: t("Next Monday, 9:00"), at: nextMondayAt(9) },
    ];
  };
  const choose = async (until: Date | null) => {
    const thread = snoozing();
    if (!thread) return;
    setSnoozing(null);
    setCustom("");
    await snooze(thread, until);
  };

  return (
    <Dialog
      open={snoozing() !== null}
      onOpenChange={(open) => !open && setSnoozing(null)}
      title={t("Snooze until…")}
      class="flex max-w-xs flex-col gap-2 p-3"
    >
      <Show when={snoozing()?.snoozed_until}>
        {(until) => (
          <p class="text-xs text-muted">
            {t("Snoozed until {time}", { time: formatWhen(until()) })}
          </p>
        )}
      </Show>
      <For each={picks()}>
        {(pick) => (
          <button
            type="button"
            class={`${smallButton} justify-start`}
            onClick={() => void choose(pick.at)}
          >
            {pick.label}
          </button>
        )}
      </For>
      <form
        class="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (custom()) void choose(new Date(custom()));
        }}
      >
        <input
          type="datetime-local"
          aria-label={t("Date and time")}
          value={custom()}
          onInput={(event) => setCustom(event.currentTarget.value)}
          class="h-7 min-w-0 flex-1 rounded-key border border-border-strong bg-elev-2 px-1.5 text-xs text-text focus:border-accent focus:outline-none"
        />
        <button type="submit" disabled={!custom()} class={smallButton}>
          {t("Snooze")}
        </button>
      </form>
      <Show when={snoozing()?.snoozed_until}>
        <button type="button" class={smallButton} onClick={() => void choose(null)}>
          {t("Unsnooze")}
        </button>
      </Show>
    </Dialog>
  );
}
