import { createMemo, createResource, createSignal, type JSX, type Resource, Show } from "solid-js";
import { commands, type DiffView, type FileView, type StatusView } from "../bindings";
import { t } from "../i18n";
import { SkeletonText } from "../ui/Feedback";
import { KeyHints } from "../ui/KeyHints";
import { List } from "../ui/List";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { loadState, ready } from "./blocks";
import { GitBlame } from "./GitBlame";
import { GitDiff } from "./GitDiff";
import {
  commitDraft,
  discard,
  type GitAction,
  gitBusy,
  gitVersion,
  runGit,
  setCommitDraft,
  showActions,
  stashAll,
} from "./git";

interface Row {
  file: FileView;
  staged: boolean;
  section: string;
}

const LETTER: Record<string, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  type_changed: "T",
};

const FILES_LABEL = "Changed files";

const FILES_WIDTH = { initial: 320, min: 220, max: 520 };

/** Changed files to stage (whole, or line by line in the diff) and the commit form. */
export function GitChanges(props: {
  path: string;
  status: Resource<StatusView>;
  onRetry: () => void;
}): JSX.Element {
  const [width, setWidth] = createColumnWidth("git-changes", FILES_WIDTH);
  const rows = createMemo<Row[]>(() => {
    const files = ready(props.status)?.files ?? [];
    return [
      ...files
        .filter((f) => f.conflicted)
        .map((file) => ({ file, staged: false, section: t("Conflicts") })),
      ...files
        .filter((f) => f.staged)
        .map((file) => ({ file, staged: true, section: t("Staged") })),
      ...files
        .filter((f) => f.unstaged || f.untracked)
        .map((file) => ({ file, staged: false, section: t("Unstaged") })),
    ];
  });
  const [selected, setSelected] = createSignal(0);
  const current = () => rows()[Math.min(selected(), Math.max(0, rows().length - 1))];
  const [blame, setBlame] = createSignal<string | null>(null);
  const [diff] = createResource(
    () => {
      const row = current();
      return row ? { path: props.path, row, version: gitVersion() } : false;
    },
    ({ path, row }): Promise<DiffView> =>
      commands.gitDiff(path, row.file.path, row.staged, row.file.untracked),
  );

  const draft = commitDraft;
  const setDraft = (change: Partial<ReturnType<typeof commitDraft>>) =>
    setCommitDraft({ ...commitDraft(), ...change });

  const focusList = () =>
    document.querySelector<HTMLElement>(`[aria-label="${t(FILES_LABEL)}"]`)?.focus();
  const focusDiff = () => document.querySelector<HTMLElement>("[data-git-diff]")?.focus();

  const toggleFile = (row: Row) =>
    void runGit(t("Stage"), () => commands.gitStage(props.path, [row.file.path], !row.staged));
  const canDiscard = (row: Row) => !row.staged && !row.file.conflicted;
  const canBlame = (row: Row) => !row.file.untracked && row.file.staged !== "added";
  const applyLines = (hunk: number, lines: number[], stage: boolean) => {
    const row = current();
    const signature = ready(diff)?.hunks[hunk]?.signature;
    if (!row || !signature) return;
    void runGit(t("Stage"), () =>
      commands.gitStageLines(props.path, {
        file: row.file.path,
        staged: !stage,
        untracked: row.file.untracked,
        hunk,
        hunk_signature: signature,
        lines,
      }),
    );
  };
  const commit = () =>
    void runGit(
      t("Commit"),
      async () => {
        const { message, amend, signOff } = draft();
        await commands.gitCommit(props.path, message, amend, signOff);
        setDraft({ message: "", amend: false });
      },
      t("Commit created"),
    );
  const actions = (row: Row) => {
    const list: GitAction[] = [
      { label: row.staged ? t("Unstage") : t("Stage"), run: () => toggleFile(row) },
    ];
    if (canDiscard(row))
      list.push({
        label: t("Discard changes…"),
        danger: true,
        run: () => discard(props.path, row.file.path),
      });
    if (canBlame(row)) list.push({ label: t("Blame"), run: () => setBlame(row.file.path) });
    list.push({ label: t("Stash all changes…"), run: () => stashAll(props.path) });
    showActions(row.file.path, list);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest("textarea, input")) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const inList = target.getAttribute("role") === "listbox";
    const row = current();
    if (event.key === "c") document.querySelector<HTMLTextAreaElement>("#git-message")?.focus();
    else if (inList && row && event.key === " ") toggleFile(row);
    else if (inList && row && event.key === "d" && canDiscard(row))
      discard(props.path, row.file.path);
    else if (inList && row && event.key === "a") actions(row);
    else return;
    event.preventDefault();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keys bubble up from the list and the diff inside
    <div class="group/hints relative flex min-h-0 flex-1" onKeyDown={onKeyDown}>
      <section
        style={{ width: `${width()}px` }}
        class="relative flex min-w-0 shrink-0 flex-col border-r border-border"
      >
        <ResizeHandle width={width()} onChange={setWidth} {...FILES_WIDTH} />
        <div class="min-h-0 flex-1">
          <List
            items={rows()}
            {...loadState(props.status, props.onRetry)}
            label={t(FILES_LABEL)}
            selectedIndex={selected()}
            onSelect={(index) => {
              setSelected(index);
              setBlame(null);
            }}
            onOpen={() => focusDiff()}
            sectionOf={(row) => row.section}
            empty={
              <p tabIndex={-1} data-autofocus class="p-4 text-sm text-muted outline-none">
                {t("Nothing to commit.")}
              </p>
            }
            renderRow={(row) => (
              <div class="flex w-full min-w-0 items-center gap-2">
                <span class="w-4 shrink-0 text-center font-mono text-xs text-muted">
                  {row.file.conflicted
                    ? "!"
                    : row.file.untracked
                      ? "?"
                      : (LETTER[(row.staged ? row.file.staged : row.file.unstaged) ?? ""] ?? "")}
                </span>
                <span class="truncate" title={row.file.path}>
                  {row.file.path}
                </span>
              </div>
            )}
          />
        </div>
        <form
          class="flex flex-col gap-2 border-t border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            commit();
          }}
        >
          <textarea
            id="git-message"
            aria-label={t("Commit message")}
            placeholder={t("Commit message")}
            rows={3}
            value={draft().message}
            onInput={(event) => setDraft({ message: event.currentTarget.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                commit();
              }
              if (event.key === "Escape") focusList();
            }}
            class="resize-y rounded-md border border-border bg-bg p-2 text-sm text-text placeholder:text-muted focus:border-accent focus:outline-none"
          />
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <label class="flex items-center gap-1">
              <input
                type="checkbox"
                checked={draft().amend}
                onChange={(event) => setDraft({ amend: event.currentTarget.checked })}
              />{" "}
              {t("Amend last commit")}
            </label>
            <label class="flex items-center gap-1">
              <input
                type="checkbox"
                checked={draft().signOff}
                onChange={(event) => setDraft({ signOff: event.currentTarget.checked })}
              />{" "}
              {t("Sign off (Signed-off-by)")}
            </label>
            <button
              type="submit"
              disabled={gitBusy() !== null}
              class="ml-auto h-7 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
            >
              {t("Commit")}
            </button>
          </div>
        </form>
      </section>
      <section class="flex min-w-0 flex-1 flex-col">
        <Show
          when={blame()}
          keyed
          fallback={
            <>
              <Show when={diff.state === "pending"}>
                <div class="p-3">
                  <SkeletonText label={t("Diff")} lines={8} />
                </div>
              </Show>
              <GitDiff
                diff={ready(diff) ?? null}
                staged={current()?.staged ?? false}
                onApply={applyLines}
                onLeave={focusList}
                label={t("Diff")}
              />
            </>
          }
        >
          {(file) => (
            <GitBlame
              path={props.path}
              file={file}
              onLeave={() => {
                setBlame(null);
                focusList();
              }}
            />
          )}
        </Show>
      </section>
      <KeyHints
        hints={[
          { keys: ["space"], label: t("stage") },
          { keys: ["enter"], label: t("diff") },
          { keys: ["d"], label: t("discard") },
          { keys: ["a"], label: t("actions") },
          { keys: ["b"], label: t("branches") },
          { keys: ["c"], label: t("commit") },
        ]}
      />
    </div>
  );
}
