import CalendarClock from "lucide-solid/icons/calendar-clock";
import MapPin from "lucide-solid/icons/map-pin";
import TriangleAlert from "lucide-solid/icons/triangle-exclamation-point";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { type AttendeeView, commands, type InviteView, type MailView } from "../bindings";
import { intlLocale, t } from "../i18n";
import { Chip } from "../ui/Chip";
import { secondaryButton } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { addDays, parseDay } from "./calendar";
import { showError, showToast } from "./state";

const ANSWERS = [
  { response: "accepted", label: "Accept", done: "Accepted" },
  { response: "tentative", label: "Maybe", done: "Maybe" },
  { response: "declined", label: "Decline", done: "Declined" },
];
const GUEST_ANSWERS: Record<string, string> = {
  accepted: "Going",
  tentative: "Maybe",
  declined: "Declined",
  needsAction: "No reply",
};
const REPEATS: Record<string, string> = {
  DAILY: "Every day",
  WEEKLY: "Every week",
  MONTHLY: "Every month",
  YEARLY: "Every year",
};
const SHOWN_GUESTS = 6;

/** "Tuesday, 12 January 2027, 14:00 – 15:00 · Europe/Zurich", in the user's time zone. */
export function inviteWhen(invite: InviteView): string {
  const day = { weekday: "long", day: "numeric", month: "long", year: "numeric" } as const;
  if (invite.start_date && invite.end_date) {
    const first = parseDay(invite.start_date);
    const last = parseDay(addDays(invite.end_date, -1));
    const dates = new Intl.DateTimeFormat(intlLocale(), day).formatRange(
      first,
      Math.max(first.getTime(), last.getTime()),
    );
    return `${dates} · ${t("All day")}`;
  }
  if (!invite.start || !invite.end) return "";
  const format = new Intl.DateTimeFormat(intlLocale(), {
    ...day,
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${format.formatRange(new Date(invite.start), new Date(invite.end))} · ${
    format.resolvedOptions().timeZone
  }`;
}

/** A simple rule in words; one with more to it (every 2 weeks, several days) only "Repeats". */
export function inviteRepeat(rule: string): string {
  const parts = new Map(rule.split(";").map((part) => part.split("=", 2) as [string, string]));
  const simple = (parts.get("INTERVAL") ?? "1") === "1" && !parts.get("BYDAY")?.includes(",");
  return t((simple && REPEATS[parts.get("FREQ") ?? ""]) || "Repeats");
}

const guestName = (guest: AttendeeView): string =>
  guest.is_self ? t("You") : (guest.name ?? guest.email);

function heading(invite: InviteView): string {
  const [guest] = invite.attendees;
  if (invite.kind === "reply" && guest) {
    const name = guestName(guest);
    if (guest.response === "accepted") return t("{name}: accepted", { name });
    if (guest.response === "declined") return t("{name}: declined", { name });
    if (guest.response === "tentative") return t("{name}: maybe", { name });
    return t("{name}: no answer yet", { name });
  }
  if (invite.state === "cancelled") return t("Event cancelled");
  return invite.kind === "request" ? t("Invitation") : t("Event");
}

/** The event a message invites to, and the answer. Every text of it is the sender's. */
export function MailInvite(props: { message: MailView }): JSX.Element {
  const [invite] = createResource(
    () => ({ id: props.message.id, version: dataVersion() }),
    ({ id }) => commands.mailInvite(id),
  );
  const [sending, setSending] = createSignal(false);
  const answer = async (response: string, done: string) => {
    setSending(true);
    try {
      const inCalendar = await commands.answerMailInvite(props.message.id, response);
      if (inCalendar) showToast(t("Reply sent: {answer}", { answer: t(done) }), "success");
      else
        showToast(
          t("Reply sent: {answer}. The event couldn't be added to your calendar.", {
            answer: t(done),
          }),
        );
      notifyDataChanged();
    } catch (failure) {
      showError(failure, t("Couldn't send the reply."));
    } finally {
      setSending(false);
    }
  };
  return (
    <Show when={ready(invite)}>
      {(shown) => (
        <section
          aria-label={t("Invitation")}
          class="flex flex-col gap-2.5 rounded-tile border border-border bg-elev-2 p-3.5"
        >
          <div class="flex min-w-0 flex-col gap-0.5">
            <span
              class="text-label uppercase"
              classList={{
                "text-danger": shown().state === "cancelled",
                "text-muted": shown().state !== "cancelled",
              }}
            >
              {heading(shown())}
            </span>
            <h3
              class="font-semibold break-words"
              classList={{ "line-through": shown().state === "cancelled" }}
            >
              {shown().title || t("(no title)")}
            </h3>
          </div>
          <div class="flex flex-col gap-1 text-row text-muted">
            <p class="flex items-start gap-1.5">
              <CalendarClock size={14} class="mt-0.5 shrink-0" />
              <span>
                {inviteWhen(shown())}
                <Show when={shown().repeat}>{(rule) => ` · ${inviteRepeat(rule())}`}</Show>
              </span>
            </p>
            <Show when={shown().location}>
              {(place) => (
                <p class="flex items-start gap-1.5">
                  <MapPin size={14} class="mt-0.5 shrink-0" />
                  <span class="min-w-0 break-words">{place()}</span>
                </p>
              )}
            </Show>
            <Show when={shown().unknown_zone}>
              {(zone) => (
                <p class="flex items-start gap-1.5 text-warning">
                  <TriangleAlert size={14} class="mt-0.5 shrink-0" />
                  {t("Unknown time zone ({zone}): the time may be wrong.", { zone: zone() })}
                </p>
              )}
            </Show>
            <Show when={shown().clashes.length > 0}>
              <p class="flex items-start gap-1.5 text-warning">
                <TriangleAlert size={14} class="mt-0.5 shrink-0" />
                <span class="min-w-0 break-words">
                  {t("At the same time: {events}", {
                    events: shown()
                      .clashes.map((title) => title || t("Busy"))
                      .join(", "),
                  })}
                </span>
              </p>
            </Show>
          </div>
          <Show when={shown().kind !== "reply"}>
            <Show when={shown().organizer}>
              {(organizer) => (
                <p class="text-meta break-words text-muted">
                  {t("Organizer")}
                  {": "}
                  <Show when={organizer().name}>
                    {(name) => <span class="text-text">{`${name()} `}</span>}
                  </Show>
                  {organizer().address}
                </p>
              )}
            </Show>
            <Show when={shown().attendees.length > 0}>
              <ul aria-label={t("Attendees")} class="flex flex-wrap gap-1.5">
                <For each={shown().attendees.slice(0, SHOWN_GUESTS)}>
                  {(guest) => (
                    <li class="min-w-0">
                      <Chip title={guest.email}>
                        {guestName(guest)}
                        <span class="text-muted">
                          {` · ${t(GUEST_ANSWERS[guest.response] ?? "No reply")}`}
                        </span>
                      </Chip>
                    </li>
                  )}
                </For>
                <Show when={shown().guests > SHOWN_GUESTS}>
                  <li class="self-center text-meta text-muted">
                    {t("+{count} more", { count: shown().guests - SHOWN_GUESTS })}
                  </li>
                </Show>
              </ul>
            </Show>
          </Show>
          <Show when={shown().state === "replaced"}>
            <p class="text-meta text-muted">
              {t("This event changed since: see the latest invitation.")}
            </p>
          </Show>
          <Show when={shown().can_answer}>
            <div class="flex flex-wrap items-center gap-2">
              <For each={ANSWERS}>
                {({ response, label, done }) => (
                  <button
                    type="button"
                    aria-pressed={shown().answer === response}
                    disabled={sending()}
                    onClick={() => void answer(response, done)}
                    class={`${secondaryButton} aria-pressed:border-transparent aria-pressed:bg-accent-soft aria-pressed:text-accent`}
                  >
                    {t(label)}
                  </button>
                )}
              </For>
              <span class="text-meta text-muted">
                <Show when={shown().repeat}>{t("Answers the whole series")}</Show>
                <Show when={shown().occurrence}>{t("This occurrence only")}</Show>
              </span>
            </div>
          </Show>
        </section>
      )}
    </Show>
  );
}
