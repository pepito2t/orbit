import ArrowLeft from "lucide-solid/icons/arrow-left";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import {
  createEffect,
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import {
  commands,
  type ForgeItemView,
  type ItemDetailView_Serialize as ItemDetailView,
  type JobView_Serialize as JobView,
  type PersonView_Serialize as PersonView,
  type ReviewStateView,
} from "../bindings";
import { t } from "../i18n";
import { platformLabel } from "../keymap/keymap";
import { Avatar } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
import { ErrorState, SkeletonText, Spinner } from "../ui/Feedback";
import { ghostButton, iconButton, primaryButton, secondaryButton } from "../ui/inputs";
import { RowMenu } from "../ui/RowMenu";
import { SectionHeader } from "../ui/SectionHeader";
import { dataVersion, ready } from "./blocks";
import { errorMessage } from "./errors";
import { ForgeMarkdown } from "./ForgeMarkdown";
import { createMergeCheck, MergeDialog } from "./ForgePanel";
import { CiIcon, StateIcon } from "./ForgeView";
import {
  approve,
  canReview,
  forgeBusy,
  hasForgePage,
  isOpenPull,
  setChangesAsked,
  setMergeAsked,
} from "./forge-actions";
import { reference } from "./forges";
import { JobRow } from "./GitPipelines";
import type { ItemTab } from "./git";
import { openExternal } from "./links";
import { PullReview } from "./PullReview";
import { showToast } from "./state";
import { relativeTime, shortTime } from "./time-groups";

/** Checks are asked again this often while one of them still runs, and the view is seen. */
const CHECKS_POLL_MS = 20_000;

const REVIEW_LABELS: Record<ReviewStateView, string> = {
  requested: "Review requested",
  approved: "Approved",
  changes_requested: "Changes requested",
  commented: "Commented",
  dismissed: "Dismissed",
};
const REVIEW_TONES: Record<ReviewStateView, string> = {
  requested: "text-muted",
  approved: "text-diff-added",
  changes_requested: "text-danger",
  commented: "text-muted",
  dismissed: "text-muted",
};

/** Read once per item and session, then refreshed in the background on open and on focus. */
const details = new Map<string, ItemDetailView>();

const tabClass = (selected: boolean) =>
  `-mb-px flex h-10 items-center border-b-2 px-1 text-row ${selected ? "border-accent font-medium text-text" : "border-transparent text-muted hover:text-text"}`;

/** An issue or pull request in Forges: its conversation, and a pull request's files. */
export function ForgeItemDetail(props: {
  id: string;
  tab: ItemTab;
  onTab: (tab: ItemTab) => void;
  onLeave: () => void;
}): JSX.Element {
  const [item] = createResource(
    () => ({ id: props.id, version: dataVersion() }),
    ({ id }) => commands.forgeItem(id),
  );
  const [accounts] = createResource(() => commands.forgeAccounts());
  const gitlab = () =>
    ready(accounts)?.find((entry) => entry.id === ready(item)?.account_id)?.kind === "gitlab";
  const isPull = () => ready(item)?.kind === "pull_request";
  const mergeCheck = createMergeCheck(
    () => props.id,
    () => ready(item),
  );

  const [detail, { refetch }] = createResource(
    () => props.id,
    async (id, { refetching }): Promise<ItemDetailView> => {
      const cached = details.get(id);
      if (cached && !refetching) return cached;
      const fresh = await commands.forgeItemDetail(id);
      details.set(id, fresh);
      return fresh;
    },
  );
  if (details.has(props.id)) void refetch();

  const [checks, { refetch: refetchChecks }] = createResource(
    () => isPull() && props.id,
    (id) => commands.forgeItemChecks(id),
  );
  const checksRunning = () =>
    (ready(checks) ?? []).some((check) => check.status === "running" || check.status === "pending");
  createEffect(() => {
    if (!checksRunning()) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refetchChecks();
    }, CHECKS_POLL_MS);
    onCleanup(() => clearInterval(timer));
  });

  const refresh = () => {
    void refetch();
    if (isPull()) void refetchChecks();
  };
  window.addEventListener("focus", refresh);
  onCleanup(() => window.removeEventListener("focus", refresh));

  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest('textarea, input, [role="dialog"]')) return;
    // The files tab's review handles its own Esc.
    if (event.key !== "Escape" || event.defaultPrevented || props.tab === "files") return;
    event.preventDefault();
    props.onLeave();
  };
  const tab = (id: ItemTab, label: string, count?: number | null) => (
    <button
      type="button"
      role="tab"
      aria-selected={props.tab === id}
      onClick={() => props.onTab(id)}
      class={tabClass(props.tab === id)}
    >
      {label}
      <Show when={count != null}>
        {" "}
        <span class="ml-1 font-mono text-mono text-muted">{count}</span>
      </Show>
    </button>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc bubbles up from the conversation
    <div class="flex h-full min-h-0 flex-col" onKeyDown={onKeyDown}>
      {/* It also refreshes on open and on focus. */}
      <RowMenu class="shrink-0" itemsFor={() => [[{ label: t("Refresh"), run: refresh }]]}>
        <header data-row-key={props.id} class="flex flex-col gap-2.5 px-5 pt-3 pb-3.5">
          <div class="flex min-h-9 items-center gap-2">
            <button
              type="button"
              aria-label={t("Back to the list")}
              title={t("Back to the list")}
              onClick={() => props.onLeave()}
              class={`${iconButton} size-6 @4xl:hidden`}
            >
              <ArrowLeft size={13} />
            </button>
            <Show when={ready(item)}>
              {(known) => (
                <StateIcon item={{ ...known(), state: ready(detail)?.state ?? known().state }} />
              )}
            </Show>
            <h1 class="min-w-0 flex-1 truncate text-title font-semibold text-text select-text">
              {ready(detail)?.title ?? ready(item)?.title}
            </h1>
            <Show when={!detail.loading} fallback={<Spinner size={12} label={t("Refreshing…")} />}>
              <button
                type="button"
                aria-label={t("Refresh")}
                title={t("Refresh")}
                onClick={refresh}
                class={`${iconButton} size-6 shrink-0`}
              >
                <RefreshCw size={13} />
              </button>
            </Show>
            <Show when={ready(detail)?.state ?? ready(item)?.state}>
              {(state) => (
                <span class="flex h-6 shrink-0 items-center rounded-full border border-border px-2.5 text-meta text-muted">
                  {t(STATE_PILLS[state()] ?? state())}
                </span>
              )}
            </Show>
            <Show when={ready(item)}>
              {(known) => (
                <Show when={isOpenPull(known())}>
                  <button
                    type="button"
                    disabled={forgeBusy()}
                    title={mergeCheck.blocked() ?? t("Merge the pull request")}
                    onClick={() => setMergeAsked(props.id)}
                    class={primaryButton}
                  >
                    {t("Merge")}
                  </button>
                  <Show when={!hasForgePage(props.id)}>
                    <MergeDialog id={props.id} check={mergeCheck} />
                  </Show>
                </Show>
              )}
            </Show>
          </div>
          <Show when={ready(item)}>
            {(known) => (
              <p class="flex min-w-0 items-center gap-1.5 text-row text-muted">
                <Avatar
                  name={ready(detail)?.author.login ?? known().author}
                  src={ready(detail)?.author.avatar ?? known().author_avatar}
                  size={18}
                />
                <span class="min-w-0 truncate">
                  <span class="text-text">{ready(detail)?.author.login ?? known().author}</span>{" "}
                  <Show
                    when={ready(detail)?.source_branch}
                    fallback={t("opened {when}", {
                      when: relativeTime(new Date(ready(detail)?.created_at ?? known().updated_at)),
                    })}
                  >
                    {(source) => (
                      <>
                        <Show when={ready(detail)?.commits} fallback={t("wants to merge into")}>
                          {(count) =>
                            count() === 1
                              ? t("wants to merge 1 commit into")
                              : t("wants to merge {count} commits into", { count: count() })
                          }
                        </Show>{" "}
                        <span class="font-mono text-mono text-accent">
                          {ready(detail)?.target_branch}
                        </span>{" "}
                        {t("from")} <span class="font-mono text-mono text-accent">{source()}</span>
                      </>
                    )}
                  </Show>
                </span>
                <span class="ml-auto flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    title={t("Open in browser")}
                    onClick={() => openExternal(known().url)}
                    class="font-mono text-mono text-muted hover:text-text hover:underline"
                  >
                    {reference(known(), gitlab()).slice(known().repo.length)}
                  </button>
                </span>
              </p>
            )}
          </Show>
          <Show when={isPull() && ready(checks)?.length ? ready(checks) : undefined}>
            {(list) => <ChecksCard checks={list()} onOpen={() => props.onTab("checks")} />}
          </Show>
        </header>
      </RowMenu>
      <Show when={isPull()}>
        <div
          role="tablist"
          aria-label={t("Pull request")}
          class="flex shrink-0 items-center gap-5 border-b border-border px-5"
        >
          {tab("conversation", t("Conversation"))}
          {tab("files", t("Files changed"), ready(detail)?.changed_files)}
          {tab("checks", t("Checks"))}
        </div>
      </Show>
      <Switch
        fallback={
          <div
            tabIndex={-1}
            data-autofocus
            class="min-h-0 flex-1 overflow-y-auto border-t border-border outline-none"
            classList={{ "border-t-0": isPull() }}
          >
            <Show
              when={ready(detail)}
              fallback={
                <Show
                  when={detail.error}
                  fallback={
                    <div class="p-5">
                      <SkeletonText label={t("Conversation")} lines={6} />
                    </div>
                  }
                >
                  <ErrorState
                    message={errorMessage(detail.error, t("Couldn't load it from the forge."))}
                    onRetry={() => void refetch()}
                  />
                </Show>
              }
            >
              {(shown) => (
                <article class="flex flex-col gap-3 p-5">
                  <CommentCard
                    author={shown().author}
                    verb={t("commented")}
                    at={shown().created_at}
                    label={t("Description")}
                  >
                    <Show
                      when={shown().body.trim()}
                      fallback={<p class="text-sm text-muted italic">{t("No description.")}</p>}
                    >
                      <ForgeMarkdown
                        text={shown().body}
                        label={t("Description")}
                        site={shown().url}
                      />
                    </Show>
                  </CommentCard>
                  <Timeline
                    detail={shown()}
                    onFiles={isPull() ? () => props.onTab("files") : undefined}
                  />
                  <Summary detail={shown()} />
                </article>
              )}
            </Show>
          </div>
        }
      >
        <Match when={isPull() && props.tab === "files"}>
          <div class="min-h-0 flex-1">
            <PullReview id={props.id} onLeave={props.onLeave} />
          </div>
        </Match>
        <Match when={isPull() && props.tab === "checks"}>
          <div tabIndex={-1} data-autofocus class="min-h-0 flex-1 overflow-y-auto p-5 outline-none">
            <Checks
              checks={ready(checks)}
              loading={checks.state === "pending"}
              error={checks.error}
              onRetry={() => void refetchChecks()}
            />
          </div>
        </Match>
      </Switch>
      <Show when={!(isPull() && props.tab === "files")}>
        <div class="shrink-0 border-t border-border px-5 py-3.5">
          <Composer id={props.id} item={ready(item) ?? undefined} onPosted={() => void refetch()} />
        </div>
      </Show>
    </div>
  );
}

const STATE_PILLS: Record<string, string> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
};

const CHECK_DOTS: Partial<Record<JobView["status"], string>> = {
  success: "bg-success",
  failed: "bg-danger",
  running: "bg-warning",
  pending: "bg-warning",
};

/** The checks' verdict in one line, each check a dot; a click opens the Checks tab. */
function ChecksCard(props: { checks: JobView[]; onOpen: () => void }): JSX.Element {
  const failed = () => props.checks.filter((check) => check.status === "failed").length;
  const running = () =>
    props.checks.filter((check) => check.status === "running" || check.status === "pending").length;
  const ci = () => (failed() > 0 ? "failure" : running() > 0 ? "pending" : "success");
  return (
    <button
      type="button"
      onClick={() => props.onOpen()}
      class="flex h-9 w-full min-w-0 items-center gap-2 rounded-card border border-border bg-elev-2 px-3 text-left text-row hover:bg-hover"
    >
      <CiIcon ci={ci()} />
      <span class="shrink-0 font-medium text-text">
        {failed() > 0
          ? t("Checks failed: {count}", { count: failed() })
          : running() > 0
            ? t("Checks running")
            : t("All checks passed")}
      </span>
      <span class="ml-auto flex min-w-0 items-center gap-2.5 overflow-hidden text-meta text-muted">
        <For each={props.checks.slice(0, 6)}>
          {(check) => (
            <span class="flex shrink-0 items-center gap-1">
              <span class={`size-1.5 rounded-full ${CHECK_DOTS[check.status] ?? "bg-faint"}`} />
              {check.name}
            </span>
          )}
        </For>
      </span>
    </button>
  );
}

/** A comment as a card: avatar, name, what they did, when; the text under it. */
function CommentCard(props: {
  author: PersonView;
  verb?: string;
  at: string;
  label: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <section
      aria-label={props.label}
      class="flex min-w-0 flex-col gap-2 rounded-card border border-border bg-elev-2 px-3.5 py-3"
    >
      <p class="flex flex-wrap items-center gap-2 text-meta text-muted">
        <Avatar name={props.author.login} src={props.author.avatar} size={20} />
        <span class="text-row font-semibold text-text">{props.author.login}</span>
        {props.verb}
        <span class="ml-auto font-mono text-mono">{shortTime(new Date(props.at))}</span>
      </p>
      <div class="min-w-0">{props.children}</div>
    </section>
  );
}

function People(props: { people: PersonView[] }): JSX.Element {
  return (
    <span class="flex flex-wrap items-center gap-2">
      <For each={props.people}>
        {(person) => (
          <span class="flex items-center gap-1">
            <Avatar name={person.login} src={person.avatar} size={16} />
            {person.login}
          </span>
        )}
      </For>
    </span>
  );
}

function Field(props: { label: string; children: JSX.Element }): JSX.Element {
  return (
    <>
      <dt class="text-meta text-muted">{props.label}</dt>
      <dd class="min-w-0">{props.children}</dd>
    </>
  );
}

/** Labels, people and milestone, when the item has any. */
function Summary(props: { detail: ItemDetailView }): JSX.Element {
  const detail = () => props.detail;
  const any = () =>
    detail().labels.length > 0 ||
    detail().assignees.length > 0 ||
    detail().reviewers.length > 0 ||
    detail().milestone;
  return (
    <Show when={any()}>
      <dl class="grid grid-cols-[max-content_1fr] items-center gap-x-4 gap-y-1.5 px-1 pt-2 text-row">
        <Show when={detail().labels.length > 0}>
          <Field label={t("Labels")}>
            <span class="flex flex-wrap gap-1.5">
              <For each={detail().labels}>{(label) => <Chip>{label}</Chip>}</For>
            </span>
          </Field>
        </Show>
        <Show when={detail().assignees.length > 0}>
          <Field label={t("Assignees")}>
            <People people={detail().assignees} />
          </Field>
        </Show>
        <Show when={detail().reviewers.length > 0}>
          <Field label={t("Reviewers")}>
            <span class="flex flex-wrap items-center gap-3">
              <For each={detail().reviewers}>
                {(reviewer) => (
                  <span class="flex items-center gap-1">
                    <Avatar name={reviewer.person.login} src={reviewer.person.avatar} size={16} />
                    {reviewer.person.login}
                    <span class={`text-meta ${REVIEW_TONES[reviewer.state]}`}>
                      {t(REVIEW_LABELS[reviewer.state])}
                    </span>
                  </span>
                )}
              </For>
            </span>
          </Field>
        </Show>
        <Show when={detail().milestone}>
          {(milestone) => <Field label={t("Milestone")}>{milestone()}</Field>}
        </Show>
      </dl>
    </Show>
  );
}

function Checks(props: {
  checks: JobView[] | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
}): JSX.Element {
  return (
    <section aria-label={t("Checks")} class="flex flex-col gap-2">
      <SectionHeader as="h2" plain title={t("Checks")} count={props.checks?.length} />
      <Show
        when={props.checks}
        fallback={
          <Show
            when={props.error}
            fallback={<Show when={props.loading}>{<SkeletonText label={t("Checks")} />}</Show>}
          >
            <ErrorState
              message={errorMessage(props.error, t("Couldn't load the checks."))}
              onRetry={props.onRetry}
            />
          </Show>
        }
      >
        {(checks) => (
          <Show
            when={checks().length > 0}
            fallback={<p class="text-meta text-muted">{t("No checks on the latest commit.")}</p>}
          >
            <ul class="flex flex-col overflow-hidden rounded-card border border-border bg-elev-2">
              <For each={checks()}>
                {(check) => (
                  <li class="border-b border-border last:border-b-0">
                    <button
                      type="button"
                      disabled={!check.url}
                      title={check.url ? t("Open on the web") : undefined}
                      onClick={() => openExternal(check.url)}
                      class="flex h-9 w-full items-center px-3.5 text-left text-row hover:bg-hover disabled:hover:bg-transparent"
                    >
                      <JobRow job={check} />
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
    </section>
  );
}

function Timeline(props: { detail: ItemDetailView; onFiles?: () => void }): JSX.Element {
  return (
    <section aria-label={t("Comments")} class="flex flex-col gap-3">
      <For each={props.detail.timeline}>
        {(entry) => (
          <>
            <Show when={entry.diff_hunk}>
              {(hunk) => <HunkCard hunk={hunk()} path={entry.path ?? ""} />}
            </Show>
            <CommentCard
              author={entry.author}
              verb={entry.review ? t(REVIEW_LABELS[entry.review]) : t("commented")}
              at={entry.created_at}
              label={t("Comment by {author}", { author: entry.author.login })}
            >
              <Show when={entry.body.trim()}>
                <ForgeMarkdown
                  text={entry.body}
                  site={props.detail.url}
                  label={t("Comment by {author}", { author: entry.author.login })}
                />
              </Show>
            </CommentCard>
          </>
        )}
      </For>
      <Show when={props.onFiles}>
        {(onFiles) => (
          <button
            type="button"
            onClick={() => onFiles()()}
            class="self-start px-1 text-meta text-accent hover:underline"
          >
            {t("Inline review comments are in Files")}
          </button>
        )}
      </Show>
    </section>
  );
}

const HUNK_LINES = 4;
const HUNK_TINTS: Record<string, string> = { "+": "bg-success-soft", "-": "bg-danger-soft" };

/** The last lines of the diff a comment on code is about, down to its line. */
function HunkCard(props: { hunk: string; path: string }): JSX.Element {
  const lines = () =>
    props.hunk
      .split("\n")
      .filter((line) => !line.startsWith("@@") && !line.startsWith("\\"))
      .slice(-HUNK_LINES);
  return (
    <section
      aria-label={props.path}
      title={props.path}
      class="overflow-hidden rounded-card border border-border bg-elev-2 py-1 font-mono text-mono"
    >
      <For each={lines()}>
        {(line) => (
          <div class={`flex h-[26px] items-center ${HUNK_TINTS[line.charAt(0)] ?? ""}`}>
            <span class="w-8 shrink-0 text-center text-muted">{line.charAt(0).trim()}</span>
            <span class="min-w-0 truncate whitespace-pre text-text">{line.slice(1)}</span>
          </div>
        )}
      </For>
    </section>
  );
}

/** A comment, and on someone else's open pull request the review verdicts beside it. */
function Composer(props: {
  id: string;
  item: ForgeItemView | undefined;
  onPosted: () => void;
}): JSX.Element {
  const reviewable = () => (props.item ? canReview(props.item) : false);
  const [text, setText] = createSignal("");
  const [sending, setSending] = createSignal(false);
  let input: HTMLTextAreaElement | undefined;
  const send = async () => {
    if (!text().trim() || sending()) return;
    setSending(true);
    try {
      await commands.commentOnForgeItem(props.id, text());
      setText("");
      showToast(t("Comment posted"), "success");
      props.onPosted();
    } catch (failure) {
      console.error("comment failed", failure);
      showToast(errorMessage(failure, t("Couldn't post the comment.")), "error");
    } finally {
      setSending(false);
    }
  };
  return (
    <div class="flex flex-col gap-2.5 rounded-card border border-border bg-elev-2 p-3 focus-within:border-accent">
      <textarea
        ref={input}
        aria-label={t("Comment")}
        placeholder={t("Leave a review comment…")}
        rows={1}
        value={text()}
        onInput={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void send();
          }
        }}
        class="max-h-48 min-h-6 resize-none bg-transparent px-1 text-row text-text [field-sizing:content] placeholder:text-muted focus:outline-none"
      />
      <div class="flex flex-wrap items-center gap-2">
        <Show when={reviewable()}>
          <button
            type="button"
            disabled={forgeBusy()}
            onClick={() => void approve(props.id)}
            class={primaryButton}
          >
            {t("Approve")}
          </button>
          <button
            type="button"
            disabled={forgeBusy()}
            onClick={() => setChangesAsked(props.id)}
            class={secondaryButton}
          >
            {t("Request changes")}
          </button>
        </Show>
        <button
          type="button"
          disabled={sending()}
          onClick={() => (text().trim() ? void send() : input?.focus())}
          class={reviewable() ? ghostButton : primaryButton}
        >
          <Show when={sending()}>
            <Spinner size={12} />
          </Show>
          {t("Comment")}
        </button>
        <span aria-hidden="true" class="ml-auto font-mono text-mono text-muted">
          {platformLabel("⌘↵")}
        </span>
      </div>
    </div>
  );
}
