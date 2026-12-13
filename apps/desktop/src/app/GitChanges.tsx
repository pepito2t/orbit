import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Check from "lucide-solid/icons/check";
import ChevronDown from "lucide-solid/icons/chevron-down";
import FileIcon from "lucide-solid/icons/file";
import { createMemo, createResource, createSignal, type JSX, type Resource, Show } from "solid-js";
import { commands, type DiffView, type FileView, type StatusView } from "../bindings";
import { t } from "../i18n";
import { SkeletonText } from "../ui/Feedback";
import { checkbox, iconButton, menuContent, menuItem, primaryButton } from "../ui/inputs";
import { List } from "../ui/List";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { loadState, ready } from "./blocks";
import { GitBlame } from "./GitBlame";
import { GitDiff } from "./GitDiff";
import { PaneHeader, RepoMenu, SidebarButton } from "./GitHeader";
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

/** The file's name, then its folder, dimmed, as Finder and the forges show it. */
function splitPath(path: string): { name: string; folder: string } {
  const slash = path.lastIndexOf("/");
  return { name: path.slice(slash + 1), folder: slash < 0 ? "" : path.slice(0, slash + 1) };
}

const FILES_WIDTH = { initial: 403, min: 220, max: 560 };

/** The commit message as a summary line and a description under a blank line. */
export function splitMessage(message: string): { summary: string; body: string } {
  const at = message.indexOf("\n");
  if (at < 0) return { summary: message, body: "" };
  return { summary: message.slice(0, at), body: message.slice(at + 1).replace(/^\n/, "") };
}

export function joinMessage(summary: string, body: string): string {
  return body ? `${summary}\n\n${body}` : summary;
}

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
  // Reloaded with the status, so they follow every stage, commit and refresh.
  const [lineCounts] = createResource(
    () => ready(props.status) && { path: props.path, status: ready(props.status) },
    async ({ path }) => {
      const [staged, unstaged] = await Promise.all([
        commands.gitLineCounts(path, true),
        commands.gitLineCounts(path, false),
      ]);
      const key = (staged: boolean, file: string) => `${staged ? "s" : "u"}:${file}`;
      return new Map([
        ...staged.map((count) => [key(true, count.path), count] as const),
        ...unstaged.map((count) => [key(false, count.path), count] as const),
      ]);
    },
  );
  const countOf = (row: Row) =>
    ready(lineCounts)?.get(`${row.staged ? "s" : "u"}:${row.file.path}`);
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

  const message = () => splitMessage(draft().message);
  const setMessage = (summary: string, body: string) =>
    setDraft({ message: joinMessage(summary, body) });
  const onMessageKey = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      commit();
    } else if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      // Enter in the summary goes on to the description, as it would without the form.
      event.preventDefault();
      const description = event.target.nextElementSibling;
      if (description instanceof HTMLElement) description.focus();
    }
    if (event.key === "Escape") focusList();
  };

  const focusList = () =>
    document.querySelector<HTMLElement>(`[aria-label="${t(FILES_LABEL)}"]`)?.focus();
  const focusDiff = () => document.querySelector<HTMLElement>("[data-git-diff]")?.focus();

  const toggleFile = (row: Row) =>
    void runGit(t("Stage"), () => commands.gitStage(props.path, [row.file.path], !row.staged));
  const sectionRows = (section: string) => rows().filter((row) => row.section === section);
  const stagedCount = () => sectionRows(t("Staged")).length;
  const toggleSection = (section: string) => {
    const stage = section !== t("Staged");
    const paths = sectionRows(section).map((row) => row.file.path);
    void runGit(t("Stage"), () => commands.gitStage(props.path, paths, stage));
  };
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
    <div class="relative flex min-h-0 flex-1" onKeyDown={onKeyDown}>
      <section
        style={{ width: `${width()}px` }}
        class="relative flex min-w-0 shrink-0 flex-col border-r border-border"
      >
        <ResizeHandle width={width()} onChange={setWidth} {...FILES_WIDTH} />
        <PaneHeader>
          <SidebarButton />
          <h2 class="shrink-0 text-body font-semibold text-text">{t("Changes")}</h2>
          <span class="min-w-0 truncate text-meta text-muted">
            {[ready(props.status)?.branch, props.path.split(/[\\/]/).pop()]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <span class="ml-auto" />
          <RepoMenu path={props.path} status={ready(props.status)} />
        </PaneHeader>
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
            renderSection={(section) => (
              <span class="flex w-full min-w-0 items-center gap-2">
                {section}
                <span class="font-mono text-mono">{sectionRows(section).length}</span>
                <Show when={section !== t("Conflicts")}>
                  <button
                    type="button"
                    onClick={() => toggleSection(section)}
                    class="ml-auto shrink-0 text-meta font-normal tracking-normal text-accent normal-case hover:underline"
                  >
                    {section === t("Staged") ? t("Unstage all") : t("Stage all")}
                  </button>
                </Show>
              </span>
            )}
            empty={
              <p tabIndex={-1} data-autofocus class="p-4 text-sm text-muted outline-none">
                {t("Nothing to commit.")}
              </p>
            }
            onRowMenu={(index) => {
              const row = rows()[index];
              if (row) actions(row);
            }}
            renderRow={(row) => (
              <div class="flex w-full min-w-0 items-center gap-2" title={row.file.path}>
                <input
                  type="checkbox"
                  tabIndex={-1}
                  class={`${checkbox} orbit-check-success`}
                  checked={row.staged}
                  aria-label={
                    row.staged
                      ? t("Unstage {file}", { file: row.file.path })
                      : t("Stage {file}", { file: row.file.path })
                  }
                  onClick={(event) => event.stopPropagation()}
                  onChange={() => toggleFile(row)}
                />
                <FileIcon size={14} class="shrink-0 text-muted" />
                <span class="flex min-w-0 flex-1 items-baseline">
                  <span class="shrink-0 text-text">{splitPath(row.file.path).name}</span>
                  <span class="ml-1.5 truncate text-meta text-muted">
                    {splitPath(row.file.path).folder}
                  </span>
                </span>
                <Show
                  when={!row.file.conflicted && countOf(row)}
                  fallback={
                    <span class="w-4 shrink-0 text-center font-mono text-mono text-muted">
                      {row.file.conflicted
                        ? "!"
                        : row.file.untracked
                          ? "?"
                          : (LETTER[(row.staged ? row.file.staged : row.file.unstaged) ?? ""] ??
                            "")}
                    </span>
                  }
                >
                  {(count) => (
                    <span class="flex shrink-0 gap-1.5 font-mono text-mono">
                      <span class="text-diff-added">+{count().added}</span>
                      <span class="text-danger">−{count().removed}</span>
                    </span>
                  )}
                </Show>
              </div>
            )}
          />
        </div>
        <form
          class="flex flex-col gap-2 border-t border-border p-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            commit();
          }}
        >
          <div class="flex flex-col gap-1 rounded-card border border-border bg-elev-2 px-3 py-2 focus-within:border-accent">
            <input
              id="git-message"
              aria-label={t("Commit summary")}
              placeholder={t("Summary")}
              value={message().summary}
              onInput={(event) => setMessage(event.currentTarget.value, message().body)}
              onKeyDown={onMessageKey}
              class="bg-transparent text-row text-text placeholder:text-muted focus:outline-none"
            />
            <textarea
              aria-label={t("Commit description")}
              placeholder={t("Describe your change…")}
              rows={1}
              value={message().body}
              onInput={(event) => setMessage(message().summary, event.currentTarget.value)}
              onKeyDown={onMessageKey}
              class="max-h-40 resize-none bg-transparent text-meta text-text [field-sizing:content] placeholder:text-muted focus:outline-none"
            />
          </div>
          <div class="flex items-center gap-1.5">
            <button type="submit" disabled={gitBusy() !== null} class={`${primaryButton} flex-1`}>
              {draft().amend
                ? t("Amend last commit")
                : stagedCount() === 1
                  ? t("Commit 1 file")
                  : stagedCount() > 1
                    ? t("Commit {count} files", { count: stagedCount() })
                    : t("Commit")}
            </button>
            <DropdownMenu>
              <DropdownMenu.Trigger
                aria-label={t("Commit options")}
                title={t("Commit options")}
                class={`${iconButton} size-7`}
              >
                <ChevronDown size={14} />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class={menuContent}>
                  <DropdownMenu.CheckboxItem
                    class={menuItem}
                    checked={draft().amend}
                    onChange={(amend) => setDraft({ amend })}
                  >
                    <span class="flex w-4 justify-center">
                      <DropdownMenu.ItemIndicator>
                        <Check size={13} />
                      </DropdownMenu.ItemIndicator>
                    </span>
                    {t("Amend last commit")}
                  </DropdownMenu.CheckboxItem>
                  <DropdownMenu.CheckboxItem
                    class={menuItem}
                    checked={draft().signOff}
                    onChange={(signOff) => setDraft({ signOff })}
                  >
                    <span class="flex w-4 justify-center">
                      <DropdownMenu.ItemIndicator>
                        <Check size={13} />
                      </DropdownMenu.ItemIndicator>
                    </span>
                    {t("Sign off (Signed-off-by)")}
                  </DropdownMenu.CheckboxItem>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu>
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
                numbers={false}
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
    </div>
  );
}
