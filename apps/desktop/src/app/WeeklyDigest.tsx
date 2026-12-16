import { createResource, For, type JSX, Show } from "solid-js";
import type { EventView } from "../bindings";
import { intlLocale, t } from "../i18n";
import { Card } from "../ui/Card";
import { Dialog } from "../ui/Dialog";
import { listRow } from "../ui/inputs";
import { OrbitRing } from "../ui/OrbitRing";
import { SectionHeader } from "../ui/SectionHeader";
import { ready } from "./blocks";
import {
  eventColor,
  eventDay,
  eventTitle,
  localDay,
  localTime,
  parseDay,
  pickDay,
} from "./calendar";
import type { DueCard } from "./HomeDashboard";
import { navigate } from "./layout";
import { digestOpen, openBlock, setDigestOpen, updateLayout } from "./state";
import { dueDay, openTrelloCard } from "./trello";
import {
  isEmpty,
  isQuietWeek,
  loadWeekDigest,
  MAX_LISTED,
  type WeekDigest,
  weekRanges,
} from "./weekly-digest";

const weekday = (day: string) =>
  new Intl.DateTimeFormat(intlLocale(), { weekday: "short" }).format(parseDay(day));

const dayMonth = (date: Date) =>
  new Intl.DateTimeFormat(intlLocale(), { day: "numeric", month: "short" }).format(date);

function Figure(props: { label: string; value: number | null }): JSX.Element {
  return (
    <Show when={props.value !== null}>
      <div class="flex items-center justify-between gap-3 py-1 text-row">
        <span class="text-muted">{props.label}</span>
        <span class="font-mono text-mono tabular-nums">{props.value}</span>
      </div>
    </Show>
  );
}

function Group(props: { title: string; count?: number; children: JSX.Element }): JSX.Element {
  return (
    <div class="flex flex-col">
      <SectionHeader plain as="div" title={props.title} count={props.count} class="pt-2 pb-1" />
      {props.children}
    </div>
  );
}

const row = `${listRow} -mx-2 h-9 w-auto! px-2`;
const when = "w-16 shrink-0 font-mono text-mono text-faint tabular-nums";

function openModule(module: "calendar" | "mail" | "forges"): void {
  setDigestOpen(false);
  updateLayout((current) => navigate(current, { type: "module", module }));
}

function openItem(id: string): void {
  setDigestOpen(false);
  openBlock(id, false);
}

function EventRow(props: { event: EventView }): JSX.Element {
  const day = () => eventDay(props.event);
  return (
    <button
      type="button"
      class={row}
      onClick={() => {
        pickDay(day());
        openModule("calendar");
      }}
    >
      <span
        aria-hidden="true"
        class="size-2 shrink-0 rounded-full"
        style={{ background: eventColor(props.event) }}
      />
      <span class={when}>
        {weekday(day())}{" "}
        {props.event.start && !props.event.all_day ? localTime(new Date(props.event.start)) : ""}
      </span>
      <span class="min-w-0 flex-1 truncate">{eventTitle(props.event)}</span>
    </button>
  );
}

function TaskRow(props: { entry: DueCard; today: string }): JSX.Element {
  const late = () => dueDay(props.entry.card.due) < props.today;
  return (
    <button
      type="button"
      class={row}
      onClick={() => {
        setDigestOpen(false);
        openTrelloCard(props.entry.account, props.entry.board, props.entry.card.id);
      }}
    >
      <span aria-hidden="true" class="size-2 shrink-0 rounded-full bg-kind-task" />
      <span class={when}>{weekday(dueDay(props.entry.card.due))}</span>
      <span class="min-w-0 flex-1 truncate">{props.entry.card.title}</span>
      <Show when={late()}>
        <span class="shrink-0 text-meta text-danger">{t("Overdue")}</span>
      </Show>
    </button>
  );
}

function Rows<T>(props: { items: readonly T[]; children: (item: T) => JSX.Element }): JSX.Element {
  return <For each={props.items.slice(0, MAX_LISTED)}>{(item) => props.children(item)}</For>;
}

function Digest(props: { digest: WeekDigest; now: Date }): JSX.Element {
  const ranges = () => weekRanges(props.now);
  const today = () => localDay(props.now);
  const lastWeek = () =>
    `${dayMonth(ranges().last.start)} – ${dayMonth(new Date(ranges().last.end.getTime() - 1))}`;
  const thisWeek = () =>
    `${dayMonth(ranges().current.start)} – ${dayMonth(new Date(ranges().current.end.getTime() - 1))}`;
  const hasLastWeek = () =>
    props.digest.calendar !== null || (props.digest.mail?.received ?? null) !== null;
  return (
    <div
      class="grid items-start gap-3.5"
      classList={{ "grid-cols-[minmax(0,1fr)_minmax(0,2fr)]": hasLastWeek() }}
    >
      <Show when={hasLastWeek()}>
        <Card class="flex flex-col gap-1 px-4" aria-label={t("Last week")}>
          <SectionHeader
            plain
            title={t("Last week")}
            action={<span class="font-mono text-mono text-muted">{lastWeek()}</span>}
          />
          <Show when={props.digest.calendar}>
            {(calendar) => <Figure label={t("Meetings")} value={calendar().meetings} />}
          </Show>
          <Show when={props.digest.mail}>
            {(mail) => <Figure label={t("Mail received")} value={mail().received} />}
          </Show>
        </Card>
      </Show>
      <Card class="flex flex-col gap-1 px-4" aria-label={t("This week")}>
        <SectionHeader
          plain
          title={t("This week")}
          action={<span class="font-mono text-mono text-muted">{thisWeek()}</span>}
        />
        <Show when={props.digest.calendar}>
          {(calendar) => (
            <Group title={t("Events")} count={calendar().upcoming.length}>
              <Rows items={calendar().upcoming}>{(event) => <EventRow event={event} />}</Rows>
            </Group>
          )}
        </Show>
        <Show when={props.digest.tasks}>
          {(tasks) => (
            <Group title={t("Tasks due or overdue")} count={tasks().length}>
              <Rows items={tasks()}>{(entry) => <TaskRow entry={entry} today={today()} />}</Rows>
            </Group>
          )}
        </Show>
        <Show when={props.digest.mail}>
          {(mail) => (
            <Group title={t("Mail")}>
              <Figure label={t("Still unread")} value={mail().unread} />
              <Figure label={t("Snoozed, waiting")} value={mail().waiting} />
              <Rows items={mail().threads}>
                {(thread) => (
                  <button type="button" class={row} onClick={() => openItem(thread.id)}>
                    <span class="w-28 shrink-0 truncate font-semibold">
                      {thread.people[0] ?? t("Me")}
                    </span>
                    <span class="min-w-0 flex-1 truncate text-muted">{thread.subject}</span>
                  </button>
                )}
              </Rows>
            </Group>
          )}
        </Show>
        <Show when={props.digest.reviews}>
          {(reviews) => (
            <Group title={t("Reviews asked of you")} count={reviews().length}>
              <Rows items={reviews()}>
                {(item) => (
                  <button type="button" class={row} onClick={() => openItem(item.block_id)}>
                    <span class="w-28 shrink-0 truncate text-meta text-faint">{item.repo}</span>
                    <span class="min-w-0 flex-1 truncate">{item.title}</span>
                  </button>
                )}
              </Rows>
            </Group>
          )}
        </Show>
      </Card>
    </div>
  );
}

export function WeeklyDigestDialog(): JSX.Element {
  const [digest] = createResource(
    () => digestOpen() || undefined,
    () => loadWeekDigest(),
  );
  return (
    <Dialog
      open={digestOpen()}
      onOpenChange={setDigestOpen}
      title={t("Weekly digest")}
      icon={<OrbitRing size={18} />}
      class="max-w-3xl p-5"
    >
      <div class="max-h-[78vh] overflow-y-auto">
        <Show when={ready(digest)}>
          {(loaded) => (
            <Show
              when={!isEmpty(loaded())}
              fallback={
                <p class="py-6 text-center text-row text-muted">
                  {t("Connect a calendar, mail, tasks or a forge to see your week here.")}
                </p>
              }
            >
              <Show when={isQuietWeek(loaded())}>
                <p class="pb-3 text-row text-muted">{t("A quiet week: nothing to report.")}</p>
              </Show>
              <Digest digest={loaded()} now={new Date()} />
            </Show>
          )}
        </Show>
      </div>
    </Dialog>
  );
}
