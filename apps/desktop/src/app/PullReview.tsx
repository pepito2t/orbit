import ArrowLeft from "lucide-solid/icons/arrow-left";
import Check from "lucide-solid/icons/check";
import ExternalLink from "lucide-solid/icons/external-link";
import MessageSquare from "lucide-solid/icons/message-square";
import PanelLeftClose from "lucide-solid/icons/panel-left-close";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  on,
  Show,
} from "solid-js";
import {
  commands,
  type LineView,
  type ReviewFileView,
  type ReviewThreadView,
  type ReviewThreadView_Serialize,
  type VerdictInput,
} from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { ErrorState, SkeletonText, Spinner } from "../ui/Feedback";
import { KeyPill } from "../ui/KeyHints";
import { List } from "../ui/List";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { openExternal } from "./ForgeView";
import { GitDiff } from "./GitDiff";
import {
  addDraft,
  type Draft,
  draftKey,
  draftsOf,
  dropSentDrafts,
  LARGE_DIFF_LINES,
  lineInput,
  lineKeys,
  lineLabel,
  removeDraft,
  threadsByLine,
  toggleViewed,
  viewedFiles,
} from "./review";
import { showToast } from "./state";
import { relativeTime } from "./time-groups";

const FILES_LABEL = "Files in the pull request";
const LETTER: Record<string, string> = { added: "A", removed: "D", modified: "M", renamed: "R" };
const button =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text";

/** Where the comment box is open: a new comment on lines, or a reply to a thread. */
type Composer =
  | { kind: "draft"; at: string; start: LineView | null; end: LineView }
  | { kind: "reply"; thread: ReviewThreadView };

/** A pull request's files, diffs and threads; comments are drafted, then sent as one review. */
const FILES_WIDTH = { initial: 288, min: 200, max: 480 };

export function PullReview(props: { id: string; onLeave: () => void }): JSX.Element {
  const [width, setWidth] = createColumnWidth("pull-files", FILES_WIDTH);
  let root: HTMLDivElement | undefined;
  const [item] = createResource(
    () => props.id,
    (id) => commands.forgeItem(id),
  );
  const [accounts] = createResource(() => commands.forgeAccounts());
  const gitlab = () =>
    ready(accounts)?.find((entry) => entry.id === ready(item)?.account_id)?.kind === "gitlab";
  const [review, { refetch, mutate }] = createResource(
    () => props.id,
    (id) => commands.forgeReview(id),
  );
  const files = () => ready(review)?.files ?? [];
  const head = () => ready(review)?.refs.head ?? "";
  const [index, setIndex] = createSignal(0);
  const file = (): ReviewFileView | undefined =>
    files()[Math.min(index(), Math.max(0, files().length - 1))];
  const [filesOpen, setFilesOpen] = createSignal(true);
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [cursorLine, setCursorLine] = createSignal<LineView | null>(null);
  const [rangeStart, setRangeStart] = createSignal<LineView | null>(null);
  const [composer, setComposer] = createSignal<Composer | null>(null);
  const [submitting, setSubmitting] = createSignal(false);
  const drafts = () => draftsOf(props.id);
  const viewed = () => viewedFiles(props.id, head());

  const threads = createMemo(() => threadsByLine(ready(review)?.threads ?? [], file()?.path ?? ""));
  const lineCount = (entry: ReviewFileView) =>
    entry.diff?.hunks.reduce((total, hunk) => total + hunk.lines.length, 0) ?? 0;
  const folded = (entry: ReviewFileView) =>
    lineCount(entry) > LARGE_DIFF_LINES && !expanded().has(entry.path);

  createEffect(on(file, () => setComposer(null)));

  const diffElement = () => root?.querySelector<HTMLElement>("[data-git-diff]");
  const focusDiff = () => diffElement()?.focus();
  const focusList = () =>
    root?.querySelector<HTMLElement>(`[aria-label="${t(FILES_LABEL)}"]`)?.focus();
  // Opened with `r` from the inbox, whose list is gone: the files take the focus.
  createEffect(() => {
    if (review.state !== "ready") return;
    queueMicrotask(() => {
      const active = document.activeElement;
      if (!active || (root && active.contains(root))) focusList();
    });
  });
  const step = (by: number) => {
    const fromDiff = diffElement()?.contains(document.activeElement) ?? false;
    setIndex(Math.min(files().length - 1, Math.max(0, index() + by)));
    // The diff that had the focus is gone with its file: the next one takes it.
    if (fromDiff) queueMicrotask(() => (diffElement() ? focusDiff() : focusList()));
  };
  /** Changes threads in place: reloading would remount the diff and lose the cursor. */
  const updateThread = (
    id: string,
    change: (thread: ReviewThreadView_Serialize) => ReviewThreadView_Serialize,
  ) =>
    mutate((current) =>
      current
        ? {
            ...current,
            threads: current.threads.map((thread) => (thread.id === id ? change(thread) : thread)),
          }
        : current,
    );

  const threadsAtCursor = (): ReviewThreadView[] => {
    const line = cursorLine();
    return line ? lineKeys(line).flatMap((at) => threads().byLine.get(at) ?? []) : [];
  };
  const comment = () => {
    const cursor = cursorLine();
    const start = rangeStart();
    if (!cursor) return;
    // Both counters only grow down a hunk: their sum orders its lines.
    const order = (line: LineView) => line.old_line + line.new_line;
    const [first, last] = start && order(start) > order(cursor) ? [cursor, start] : [start, cursor];
    const end = lineInput(last);
    if (!end) return;
    setComposer({
      kind: "draft",
      at: draftKey({ end }),
      start: first && first !== last ? first : null,
      end: last,
    });
  };
  const reply = () => {
    const thread = threadsAtCursor()[0];
    if (thread) setComposer({ kind: "reply", thread });
  };
  const resolve = async (thread: ReviewThreadView | undefined) => {
    if (!thread?.can_resolve) return;
    try {
      await commands.forgeReviewResolve(props.id, thread.id, !thread.resolved);
      updateThread(thread.id, (known) => ({ ...known, resolved: !thread.resolved }));
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't update the thread.")), "error");
    }
  };
  const saveComposer = async (text: string) => {
    const open = composer();
    const current = file();
    if (!open || !current || !text.trim()) return;
    if (open.kind === "draft") {
      const end = lineInput(open.end);
      if (!end) return;
      addDraft(props.id, {
        path: current.path,
        old_path: current.old_path ?? null,
        start: lineInput(open.start),
        end,
        body: text.trim(),
      });
    } else {
      try {
        await commands.forgeReviewReply(props.id, open.thread.reply_to, text);
        const author = ready(item)?.account_login ?? "";
        updateThread(open.thread.id, (known) => ({
          ...known,
          comments: [
            ...known.comments,
            { author, body: text.trim(), created_at: new Date().toISOString() },
          ],
        }));
      } catch (failure) {
        showToast(errorMessage(failure, t("Couldn't post the reply.")), "error");
        return;
      }
    }
    setComposer(null);
    focusDiff();
  };

  const [submitOpen, setSubmitOpen] = createSignal(false);
  const [verdict, setVerdict] = createSignal<VerdictInput>("comment");
  const [summary, setSummary] = createSignal("");
  const submit = async () => {
    const refs = ready(review)?.refs;
    if (!refs || submitting()) return;
    const sending = drafts();
    setSubmitting(true);
    try {
      const done = await commands.forgeReviewSubmit(props.id, {
        verdict: verdict(),
        body: summary(),
        comments: sending.map(({ id: _id, ...draft }) => draft),
        refs,
      });
      dropSentDrafts(
        props.id,
        sending.slice(0, done.sent).map((draft) => draft.id),
      );
      if (done.summary_sent) setSummary("");
      if (done.error) {
        const reason = t(done.error);
        showToast(
          sending.length > 0
            ? t("{sent} of {total} comments sent, then: {error}", {
                sent: done.sent,
                total: sending.length,
                error: reason,
              })
            : reason,
          "error",
        );
      } else {
        setSubmitOpen(false);
        showToast(t("Review sent"), "success");
      }
      // The sent drafts are threads now; reloading moves the cursor back to the top.
      if (done.sent > 0) await refetch();
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't send the review.")), "error");
    } finally {
      setSubmitting(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest('textarea, input, [role="dialog"]')) return;
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const current = file();
    const handlers: Record<string, () => void> = {
      n: () => step(1),
      p: () => step(-1),
      c: comment,
      r: reply,
      R: () => void resolve(threadsAtCursor()[0]),
      x: () => current && toggleViewed(props.id, head(), current.path),
      s: () => setSubmitOpen(true),
      Escape: props.onLeave,
    };
    const handler = handlers[event.key];
    if (!handler) return;
    event.preventDefault();
    event.stopPropagation();
    handler();
  };

  const below = (line: LineView): JSX.Element => {
    const keys = lineKeys(line);
    const here = () => keys.flatMap((at) => threads().byLine.get(at) ?? []);
    const mine = () =>
      drafts().filter((draft) => draft.path === file()?.path && keys.includes(draftKey(draft)));
    const composing = () => {
      const open = composer();
      if (open?.kind === "draft") return keys.includes(open.at) ? open : null;
      return open && here().includes(open.thread) ? open : null;
    };
    return (
      <Show when={here().length > 0 || mine().length > 0 || composing()}>
        <div class="flex flex-col gap-2 border-y border-border bg-elev-1 px-3 py-2 font-sans text-sm whitespace-normal">
          <For each={here()}>
            {(thread) => (
              <ThreadBox
                thread={thread}
                onResolve={() => void resolve(thread)}
                onReply={() => setComposer({ kind: "reply", thread })}
              />
            )}
          </For>
          <For each={mine()}>
            {(draft) => <DraftBox draft={draft} onDelete={() => removeDraft(props.id, draft.id)} />}
          </For>
          <Show when={composing()}>
            {(open) => (
              <CommentBox
                label={composerLabel(open())}
                action={open().kind === "reply" ? t("Reply") : t("Add to review")}
                onSave={(text) => void saveComposer(text)}
                onCancel={() => {
                  setComposer(null);
                  focusDiff();
                }}
              />
            )}
          </Show>
        </div>
      </Show>
    );
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keys bubble up from the file list and the diff inside
    <div ref={root} class="group/hints relative flex h-full min-h-0" onKeyDown={onKeyDown}>
      <Show when={filesOpen()}>
        <section
          style={{ width: `${width()}px` }}
          class="relative flex min-w-0 shrink-0 flex-col border-r border-border"
        >
          <ResizeHandle width={width()} onChange={setWidth} {...FILES_WIDTH} />
          <div class="flex h-9 items-center gap-1.5 border-b border-border px-2 text-xs text-muted">
            <button
              type="button"
              aria-label={t("Back to the inbox")}
              title={`${t("Back to the inbox")} (Esc)`}
              onClick={() => props.onLeave()}
              class="flex size-6 items-center justify-center rounded hover:bg-elev-2 hover:text-text"
            >
              <ArrowLeft size={13} />
            </button>
            <span class="truncate">
              {t("{count} files", { count: files().length })} ·{" "}
              {t("{count} viewed", { count: viewed().length })}
            </span>
            <button
              type="button"
              aria-label={t("Hide the files")}
              title={t("Hide the files")}
              onClick={() => setFilesOpen(false)}
              class="ml-auto flex size-6 items-center justify-center rounded hover:bg-elev-2 hover:text-text"
            >
              <PanelLeftClose size={13} />
            </button>
          </div>
          <div class="min-h-0 flex-1">
            <List
              items={files()}
              loading={review.state === "pending"}
              label={t(FILES_LABEL)}
              rowHeight={28}
              selectedIndex={index()}
              onSelect={setIndex}
              onOpen={() => focusDiff()}
              empty={<p class="p-4 text-sm text-muted">{t("No changed files.")}</p>}
              renderRow={(entry) => (
                <FileRow
                  file={entry}
                  viewed={viewed().includes(entry.path)}
                  comments={
                    (ready(review)?.threads ?? []).filter((thread) => thread.path === entry.path)
                      .length + drafts().filter((draft) => draft.path === entry.path).length
                  }
                />
              )}
            />
          </div>
        </section>
      </Show>
      <section class="flex min-w-0 flex-1 flex-col">
        <header class="flex min-h-9 flex-wrap items-center gap-2 border-b border-border px-3 py-1">
          <Show when={!filesOpen()}>
            <button
              type="button"
              aria-label={t("Show the files")}
              title={t("Show the files")}
              onClick={() => setFilesOpen(true)}
              class="flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
            >
              <PanelLeftOpen size={13} />
            </button>
          </Show>
          <span class="min-w-0 truncate text-sm font-medium" title={ready(item)?.title}>
            {ready(item)?.title ?? t("Pull request")}
          </span>
          <span class="truncate font-mono text-xs text-muted">{file()?.path}</span>
          <span class="ml-auto flex items-center gap-1.5">
            <Show when={file()?.diff && cursorLine()}>
              <button
                type="button"
                title={`${t("Comment on the line picked in the diff; shift-click a second line for a range")} (c)`}
                onClick={comment}
                class={button}
              >
                <MessageSquare size={12} /> {t("Comment")}
              </button>
            </Show>
            <Show when={file()}>
              {(current) => (
                <button
                  type="button"
                  aria-pressed={viewed().includes(current().path)}
                  title={`${t("Viewed")} (x)`}
                  onClick={() => toggleViewed(props.id, head(), current().path)}
                  class={button}
                >
                  <Check size={12} /> {t("Viewed")}
                </button>
              )}
            </Show>
            <button
              type="button"
              title={`${t("Submit review")} (s)`}
              onClick={() => setSubmitOpen(true)}
              class="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2 text-xs text-accent-contrast"
            >
              {t("Submit review")}
              <Show when={drafts().length > 0}>
                <span class="rounded-full bg-bg/30 px-1.5">{drafts().length}</span>
              </Show>
            </button>
          </span>
        </header>
        <Show when={review.error}>
          <ErrorState
            message={errorMessage(review.error, t("Couldn't load the pull request."))}
            onRetry={() => void refetch()}
          />
        </Show>
        <Show when={review.state === "pending"}>
          <div class="p-3">
            <SkeletonText label={t("Diff")} lines={8} />
          </div>
        </Show>
        <Show when={threads().outdated.length > 0}>
          <div class="flex flex-col gap-2 border-b border-border bg-elev-1 px-3 py-2 text-sm">
            <p class="text-xs text-muted">{t("On code that changed since")}</p>
            <For each={threads().outdated}>
              {(thread) => <ThreadBox thread={thread} onResolve={() => void resolve(thread)} />}
            </For>
          </div>
        </Show>
        <div class="min-h-0 flex-1">
          <Show when={file()} keyed>
            {(current) => (
              <Show
                when={current.diff && !folded(current)}
                fallback={
                  <div class="flex flex-col items-start gap-2 p-6 text-sm text-muted">
                    <Show
                      when={current.diff}
                      fallback={
                        <>
                          <p>
                            {current.status === "renamed" &&
                            current.additions + current.deletions === 0
                              ? t("Renamed, no changes.")
                              : t("No diff to show: a binary file, or too large for the forge.")}
                          </p>
                          <Show when={ready(item)}>
                            {(known) => (
                              <button
                                type="button"
                                onClick={() => openExternal(known().url)}
                                class={button}
                              >
                                <ExternalLink size={12} /> {t("Open in browser")}
                              </button>
                            )}
                          </Show>
                        </>
                      }
                    >
                      <p>{t("Large diff: {count} lines.", { count: lineCount(current) })}</p>
                      <button
                        type="button"
                        onClick={() => {
                          setExpanded(new Set([...expanded(), current.path]));
                          queueMicrotask(focusDiff);
                        }}
                        class={button}
                      >
                        {t("Show the diff")}
                      </button>
                    </Show>
                  </div>
                }
              >
                <GitDiff
                  diff={current.diff ?? null}
                  staged
                  numbers
                  label={t("Diff of {path}", { path: current.path })}
                  below={below}
                  onCursor={(line, start) => {
                    setCursorLine(line);
                    setRangeStart(start);
                  }}
                  onLeave={focusList}
                />
              </Show>
            )}
          </Show>
        </div>
      </section>
      <Dialog
        open={submitOpen()}
        onOpenChange={setSubmitOpen}
        title={t("Submit review")}
        class="max-w-lg p-5"
      >
        <SubmitForm
          gitlab={gitlab()}
          drafts={drafts().length}
          verdict={verdict()}
          onVerdict={setVerdict}
          summary={summary()}
          onSummary={setSummary}
          busy={submitting()}
          onSubmit={() => void submit()}
        />
      </Dialog>
    </div>
  );
}

function composerLabel(open: Composer): string {
  if (open.kind === "reply") return t("Reply");
  const end = lineInput(open.end);
  return end
    ? t("Comment on line {line}", { line: lineLabel({ start: lineInput(open.start), end }) })
    : t("Comment");
}

function FileRow(props: { file: ReviewFileView; viewed: boolean; comments: number }): JSX.Element {
  const name = () => props.file.path.split("/").pop() ?? props.file.path;
  return (
    <div
      class="flex w-full min-w-0 items-center gap-2 text-sm"
      classList={{ "opacity-60": props.viewed }}
      title={props.file.path}
    >
      <span class="w-3 shrink-0 text-center font-mono text-xs text-muted">
        {LETTER[props.file.status] ?? ""}
      </span>
      <span class="truncate">{name()}</span>
      <Show when={props.comments > 0}>
        <span class="flex shrink-0 items-center gap-0.5 text-xs text-muted">
          <MessageSquare size={11} /> {props.comments}
        </span>
      </Show>
      <span class="ml-auto shrink-0 font-mono text-[0.625rem] text-muted">
        +{props.file.additions} −{props.file.deletions}
      </span>
      <Show when={props.viewed}>
        <Check size={12} class="shrink-0 text-muted" aria-label={t("Viewed")} />
      </Show>
    </div>
  );
}

/** `onReply` only for threads on a line of the diff: the reply box opens under that line. */
function ThreadBox(props: {
  thread: ReviewThreadView;
  onResolve: () => void;
  onReply?: () => void;
}): JSX.Element {
  return (
    <article
      aria-label={t("Review thread")}
      class="flex flex-col gap-1.5 rounded-md border border-border bg-bg p-2"
      classList={{ "opacity-70": props.thread.resolved }}
    >
      <For each={props.thread.comments}>
        {(entry) => (
          <div>
            <p class="text-xs text-muted">
              <span class="font-medium text-text">{entry.author}</span> ·{" "}
              {relativeTime(new Date(entry.created_at))}
            </p>
            <p class="whitespace-pre-wrap break-words">{entry.body}</p>
          </div>
        )}
      </For>
      <div class="flex items-center gap-2 text-xs text-muted">
        <Show when={props.thread.resolved}>
          <span>{t("Resolved")}</span>
        </Show>
        <Show when={props.thread.can_resolve}>
          <button
            type="button"
            title={`${props.thread.resolved ? t("Reopen") : t("Resolve")} (⇧R)`}
            onClick={() => props.onResolve()}
            class="hover:text-text"
          >
            {props.thread.resolved ? t("Reopen") : t("Resolve")}
          </button>
        </Show>
        <Show when={props.onReply}>
          {(reply) => (
            <button
              type="button"
              title={`${t("Reply")} (r)`}
              onClick={() => reply()()}
              class="ml-auto hover:text-text"
            >
              {t("Reply")}
            </button>
          )}
        </Show>
      </div>
    </article>
  );
}

function DraftBox(props: { draft: Draft; onDelete: () => void }): JSX.Element {
  return (
    <article
      aria-label={t("Pending comment")}
      class="flex flex-col gap-1 rounded-md border border-dashed border-accent bg-bg p-2"
    >
      <p class="text-xs text-muted">
        {t("Pending · line {line}", { line: lineLabel(props.draft) })}
      </p>
      <p class="whitespace-pre-wrap break-words">{props.draft.body}</p>
      <button
        type="button"
        onClick={() => props.onDelete()}
        class="self-start text-xs text-muted hover:text-danger"
      >
        {t("Delete")}
      </button>
    </article>
  );
}

function CommentBox(props: {
  label: string;
  action: string;
  onSave: (text: string) => void;
  onCancel: () => void;
}): JSX.Element {
  const [text, setText] = createSignal("");
  return (
    <div class="flex flex-col gap-1.5">
      <textarea
        aria-label={props.label}
        placeholder={props.label}
        rows={3}
        value={text()}
        ref={(element) => queueMicrotask(() => element.focus())}
        onInput={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            props.onSave(text());
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            props.onCancel();
          }
        }}
        class="resize-y rounded-md border border-border bg-bg p-2 text-text placeholder:text-muted focus:border-accent focus:outline-none"
      />
      <div class="flex justify-end gap-1.5">
        <button type="button" onClick={() => props.onCancel()} class={button}>
          {t("Cancel")} <KeyPill keys={["escape"]} />
        </button>
        <button
          type="button"
          disabled={!text().trim()}
          onClick={() => props.onSave(text())}
          class="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2 text-xs text-accent-contrast disabled:opacity-60"
        >
          {props.action} <KeyPill keys={["mod+enter"]} />
        </button>
      </div>
    </div>
  );
}

const VERDICTS: { value: VerdictInput; label: string }[] = [
  { value: "comment", label: "Comment" },
  { value: "approve", label: "Approve" },
  { value: "request_changes", label: "Request changes" },
];

function SubmitForm(props: {
  gitlab: boolean;
  drafts: number;
  verdict: VerdictInput;
  onVerdict: (verdict: VerdictInput) => void;
  summary: string;
  onSummary: (text: string) => void;
  busy: boolean;
  onSubmit: () => void;
}): JSX.Element {
  return (
    <form
      class="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit();
      }}
    >
      <p class="text-sm text-muted">
        {t("{count} pending comments go with the review.", { count: props.drafts })}
      </p>
      <textarea
        aria-label={t("Summary")}
        placeholder={t("Summary")}
        rows={4}
        data-autofocus
        value={props.summary}
        onInput={(event) => props.onSummary(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            props.onSubmit();
          }
        }}
        class="resize-y rounded-md border border-border bg-bg p-2 text-sm text-text placeholder:text-muted focus:border-accent focus:outline-none"
      />
      <fieldset class="flex flex-col gap-1.5 text-sm">
        <legend class="sr-only">{t("Verdict")}</legend>
        <For each={VERDICTS}>
          {(choice) => (
            <label class="flex items-center gap-2">
              <input
                type="radio"
                name="verdict"
                value={choice.value}
                checked={props.verdict === choice.value}
                onChange={() => props.onVerdict(choice.value)}
              />
              {t(choice.label)}
            </label>
          )}
        </For>
      </fieldset>
      <Show when={props.gitlab && props.verdict === "request_changes"}>
        <p class="rounded-md border border-border bg-elev-1 p-2 text-xs text-muted">
          {t(
            "GitLab has no “Request changes” on every plan: your comments and summary are posted, and your approval is withdrawn if you gave one.",
          )}
        </p>
      </Show>
      <div class="flex justify-end">
        <button
          type="submit"
          disabled={props.busy}
          class="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-sm text-accent-contrast disabled:opacity-60"
        >
          <Show when={props.busy}>
            <Spinner size={12} />
          </Show>
          {t("Submit review")} <KeyPill keys={["mod+enter"]} />
        </button>
      </div>
    </form>
  );
}
