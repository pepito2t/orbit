import { createSignal, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { smallButton } from "../ui/inputs";
import { notifyDataChanged } from "./blocks";
import { type Snoozable, setLastSnooze, setSnoozing, snoozing } from "./mail";
import { formatWhen, nextMondayAt, todayAt, tomorrowAt } from "./reminders";
import { pushUndo, showError } from "./state";

/** Snoozes (or, with `null`, brings back) conversations; undo restores what each was. */
async function snooze(threads: readonly Snoozable[], until: Date | null): Promise<void> {
  const results = await Promise.allSettled(
    threads.map((thread) => commands.snoozeMailThread(thread.id, until?.toISOString() ?? null)),
  );
  const done = threads.filter((_, at) => results[at]?.status === "fulfilled");
  const failed = results.find((result) => result.status === "rejected");
  if (failed) showError(failed.reason, t("Couldn't snooze."));
  if (done.length === 0) return;
  setLastSnooze({ ids: done.map((thread) => thread.id), until });
  notifyDataChanged();
  const label = until
    ? t("Snoozed until {time}", { time: formatWhen(until) })
    : t("Back in the inbox");
  pushUndo({
    label: done.length > 1 ? t("{label} ({count} threads)", { label, count: done.length }) : label,
    undo: async () => {
      await Promise.all(
        done.map((thread) => commands.snoozeMailThread(thread.id, thread.snoozed_until ?? null)),
      );
      notifyDataChanged();
    },
  });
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
  /** One conversation shows when it comes back and can come back now. */
  const snoozedUntil = () => {
    const threads = snoozing();
    return threads?.length === 1 ? threads[0]?.snoozed_until : null;
  };
  const choose = async (until: Date | null) => {
    const threads = snoozing();
    if (!threads) return;
    setSnoozing(null);
    setCustom("");
    await snooze(threads, until);
  };

  return (
    <Dialog
      open={snoozing() !== null}
      onOpenChange={(open) => !open && setSnoozing(null)}
      title={t("Snooze until…")}
      class="flex max-w-xs flex-col gap-2 p-3"
    >
      <Show when={snoozedUntil()}>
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
      <Show when={snoozedUntil()}>
        <button type="button" class={smallButton} onClick={() => void choose(null)}>
          {t("Unsnooze")}
        </button>
      </Show>
    </Dialog>
  );
}
