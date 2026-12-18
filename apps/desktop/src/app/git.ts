import { createSignal } from "solid-js";
import {
  type BranchView,
  type CommitView,
  commands,
  type OperationAction,
  type RepoEntry,
  type StashView,
  type TagView,
} from "../bindings";
import { t } from "../i18n";
import { errorMessage } from "./errors";
import { navigate } from "./layout";
import { layout, showToast, updateLayout } from "./state";

/** What the Forges module shows, picked in its sidebar or with 1 / 2. */
export type GitPlace =
  /** The forge inbox, or with `repo` (its path) every open PR and issue of an open repo. */
  /** `forgeRepo`: one forge repo's items in the inbox, for a repo Orbit has no folder of. */
  | { kind: "inbox"; involvement?: string; repo?: string; forgeRepo?: string }
  | { kind: "changes" }
  /** `ref`: the sidebar entry (branch, tag) that led to `commit`. */
  | { kind: "history"; commit?: string; ref?: string }
  | { kind: "stash"; index: number; commit: string; message: string }
  /** The repo's recent CI/CD pipelines, their jobs and logs. */
  | { kind: "pipelines" }
  /** An issue or pull request (its block id), on its conversation or a pull request's files;
   * needs no local repo. `from`: the list it was opened from, which leaving it goes back to. */
  | { kind: "review"; id: string; tab: ItemTab; from?: InboxPlace }
  /** A repo over SSH at a glance: its commits, remotes, branches and working tree. */
  | { kind: "overview" };

export type ItemTab = "conversation" | "files" | "checks";

export type InboxPlace = Extract<GitPlace, { kind: "inbox" }>;

/** Whether a place belongs to the open repo rather than the forge inbox. */
export function inRepo(place: GitPlace): boolean {
  if (place.kind === "review") return Boolean(place.from?.repo);
  if (place.kind === "inbox") return Boolean(place.repo);
  return true;
}

export interface GitAction {
  label: string;
  run: () => void;
  danger?: boolean;
}

/** A question before acting: a confirmation, optionally with a name and a message to type. */
export interface GitAsk {
  title: string;
  body?: string;
  confirm: string;
  danger?: boolean;
  /** A line to type first (a name), with its label and starting text. */
  name?: { label: string; initial: string; optional?: boolean };
  /** A free text under it (an annotated tag's message). */
  message?: boolean;
  run: (name: string, message: string) => void;
}

const REPO_KEY = "orbit.git.repo";

/** Where the module opens and where "Inbox" leads, from anywhere. */
export const INBOX_HOME: GitPlace = { kind: "inbox", involvement: "review_requested" };

// Keyed by the pane's id, not its index: closing a split shifts the indexes after it.
const paneId = (index: number) => layout.panes[index]?.id ?? "";

/** Each split keeps its own repo and place; a split never set shows the last ones picked
 * anywhere. The sidebar and the keys act on the focused split. */
const [repos, setRepos] = createSignal<{
  last: string | null;
  byPane: Record<string, string | null>;
}>({ last: localStorage.getItem(REPO_KEY), byPane: {} });
export const gitRepoIn = (pane: number): string | null => {
  const { last, byPane } = repos();
  const id = paneId(pane);
  return id in byPane ? (byPane[id] ?? null) : last;
};
export const gitRepo = (): string | null => gitRepoIn(layout.focused);
const [places, setPlaces] = createSignal<{ last: GitPlace; byPane: Record<string, GitPlace> }>({
  last: INBOX_HOME,
  byPane: {},
});
const gitPlaceIn = (pane: number): GitPlace => places().byPane[paneId(pane)] ?? places().last;
export const gitPlace = (): GitPlace => gitPlaceIn(layout.focused);
export function setGitPlace(place: GitPlace, pane: number = layout.focused): void {
  setPlaces((current) => ({ last: place, byPane: { ...current.byPane, [paneId(pane)]: place } }));
}
/** With no repo open, only the inbox is left to show. */
export const shownPlaceIn = (pane: number): GitPlace => {
  const place = gitPlaceIn(pane);
  return gitRepoIn(pane) || !inRepo(place) ? place : INBOX_HOME;
};
export const shownPlace = (): GitPlace => shownPlaceIn(layout.focused);
export const [gitVersion, setGitVersion] = createSignal(0);
/** Asked from the sidebar, run by the Forges view: add a local folder, or one over SSH. */
export const [repoAddRequest, requestRepoAdd] = createSignal<"local" | "ssh" | null>(null);
export const [gitBusy, setGitBusy] = createSignal<string | null>(null);
export const [gitActions, setGitActions] = createSignal<{
  title: string;
  actions: GitAction[];
} | null>(null);
export const [gitAsk, setGitAsk] = createSignal<GitAsk | null>(null);
/** The commit being written: it outlives a look at the history. */
export const [commitDraft, setCommitDraft] = createSignal({
  message: "",
  amend: false,
  signOff: false,
});

/** The SSH host of a repo on another machine (its id is `ssh://<host>/<path>`), else null. */
export const remoteHost = (repo: string): string | null =>
  /^ssh:\/\/([^/]+)\//.exec(repo)?.[1] ?? null;

/** Opens the action menu, unless there is nothing to do. */
export function showActions(title: string, actions: GitAction[]): void {
  if (actions.length > 0) setGitActions({ title, actions });
}

/** Where a repo opens: its changes, or over SSH its overview. */
export const repoHome = (path: string): GitPlace =>
  remoteHost(path) ? { kind: "overview" } : { kind: "changes" };

export function setGitRepo(path: string | null, pane: number = layout.focused): void {
  const before = gitRepoIn(pane);
  const id = paneId(pane);
  if (path === before) {
    // A split that only followed the others keeps this repo from now on.
    if (!(id in repos().byPane))
      setRepos((current) => ({ ...current, byPane: { ...current.byPane, [id]: path } }));
    return;
  }
  setRepos((current) => ({ last: path, byPane: { ...current.byPane, [id]: path } }));
  if (path) localStorage.setItem(REPO_KEY, path);
  // The inbox and its items stay; anything else belonged to the previous repo.
  if (path && before && inRepo(gitPlaceIn(pane))) setGitPlace(repoHome(path), pane);
}

/** Opens a repo where it starts: its changes, or over SSH its overview. */
export function showRepo(path: string, pane: number = layout.focused): void {
  setGitRepo(path, pane);
  setGitPlace(repoHome(path), pane);
}

/** Opens Forges on an issue or pull request (its block id), keeping the list it came from. */
export function openItem(id: string, tab: ItemTab = "conversation"): void {
  const current = gitPlace();
  const from =
    current.kind === "inbox" ? current : current.kind === "review" ? current.from : undefined;
  setGitPlace({ kind: "review", id, tab, from });
  updateLayout((current) => navigate(current, { type: "module", module: "forges" }));
}

/** Opens Forges on the files of a pull request under review. */
export const openReview = (id: string): void => openItem(id, "files");

/** Opens Forges on a repository folder (a code session's, for instance), at its changes. */
export function openGitAt(path: string | null): void {
  setGitRepo(path);
  setGitPlace({ kind: "changes" });
  updateLayout((current) => navigate(current, { type: "module", module: "forges" }));
}

const refreshGit = (): void => {
  setGitVersion((version) => version + 1);
};

/** Runs one git action: busy label, a toast when it fails (or `done` when it succeeds), refresh. */
export async function runGit(
  label: string,
  work: () => Promise<unknown>,
  done?: string,
): Promise<boolean> {
  setGitBusy(label);
  try {
    await work();
    if (done) showToast(done, "success");
    return true;
  } catch (failure) {
    console.error(`${label} failed`, failure);
    showToast(errorMessage(failure, t("{label} failed.", { label })), "error");
    return false;
  } finally {
    setGitBusy(null);
    refreshGit();
  }
}

/** Orbit forgets the repo once the user says so; the folder stays on disk. */
export function removeRepo(entry: RepoEntry): void {
  setGitAsk({
    title: t("Remove {name} from Orbit?", { name: entry.name }),
    body: t("The folder stays on your disk: add it again any time."),
    confirm: t("Remove"),
    danger: true,
    run: () =>
      void commands.removeGitRepo(entry.path).then(
        () => {
          refreshGit();
          showToast(t("{name} removed: the folder stays on your disk.", { name: entry.name }));
        },
        (failure: unknown) =>
          showToast(errorMessage(failure, t("Couldn't remove the repo.")), "error"),
      ),
  });
}

/** Merge, rebase, cherry-pick, revert, continue: they may stop on conflicts. */
export function runOperation(path: string, label: string, action: OperationAction): void {
  void runGit(label, async () => {
    const outcome = await commands.gitOperation(path, action);
    if (outcome === "conflicts") {
      setGitPlace({ kind: "changes" });
      showToast(t("Conflicts: resolve them, stage the files, then Continue."));
    } else {
      showToast(t("{label} done", { label }), "success");
    }
  });
}

const askName = (
  title: string,
  initial: string,
  run: (name: string, message: string) => void,
  options: { message?: boolean; label?: string } = {},
) =>
  setGitAsk({
    title,
    confirm: title,
    name: { label: options.label ?? t("Name"), initial, optional: options.label !== undefined },
    message: options.message,
    run,
  });

const newBranch = (path: string, start: string) =>
  askName(t("New branch"), "", (name) => {
    void runGit(
      t("New branch"),
      () => commands.gitBranch(path, { kind: "create", name, start }),
      t("On {name}", { name }),
    );
  });

const newTag = (path: string, commit: string) =>
  askName(
    t("New tag"),
    "",
    (name, message) => {
      void runGit(
        t("New tag"),
        () => commands.gitTag(path, { kind: "create", name, commit, message }),
        t("Tag {name} created", { name }),
      );
    },
    { message: true },
  );

/** `git branch -d` first: an unmerged branch is only deleted once the user says so. */
async function deleteBranch(path: string, name: string): Promise<void> {
  try {
    await commands.gitBranch(path, { kind: "delete", name, force: false });
    showToast(t("Branch {name} deleted", { name }), "success");
    refreshGit();
  } catch (failure) {
    const message = errorMessage(failure, t("Couldn't delete the branch."));
    if (!message.includes("not fully merged")) {
      showToast(message, "error");
      return;
    }
    setGitAsk({
      title: t("{name} isn't merged", { name }),
      body: t("Its commits are in no other branch. Delete it anyway?"),
      confirm: t("Delete anyway"),
      danger: true,
      run: () =>
        void runGit(
          t("Delete"),
          () => commands.gitBranch(path, { kind: "delete", name, force: true }),
          t("Branch {name} deleted", { name }),
        ),
    });
  }
}

export function branchActions(
  path: string,
  branch: BranchView,
  current: string | null,
  remotes: readonly string[] = [],
): GitAction[] {
  const name = branch.name;
  const actions: GitAction[] = [];
  if (!branch.current) {
    actions.push({
      label: t("Switch to {name}", { name }),
      run: () =>
        void runGit(
          t("Switch"),
          () => commands.gitBranch(path, { kind: "checkout", name }),
          t("Switched to {name}", { name }),
        ),
    });
  }
  actions.push({ label: t("New branch from {name}…", { name }), run: () => newBranch(path, name) });
  if (!branch.current && current) {
    actions.push(
      {
        label: t("Merge {name} into {current}", { name, current }),
        run: () => runOperation(path, t("Merge"), { kind: "merge", branch: name }),
      },
      {
        label: t("Rebase {current} onto {name}", { name, current }),
        run: () => runOperation(path, t("Rebase"), { kind: "rebase", onto: name }),
      },
    );
  }
  // Longest match: a remote's own name may hold a slash.
  const remote = branch.remote
    ? ([...remotes]
        .sort((a, b) => b.length - a.length)
        .find((candidate) => name.startsWith(`${candidate}/`)) ?? name.split("/")[0])
    : null;
  if (remote && !branch.name.endsWith("/HEAD")) {
    actions.push({
      label: t("Delete on {remote}…", { remote }),
      danger: true,
      run: () =>
        setGitAsk({
          title: t("Delete {name} on {remote}?", { name, remote }),
          body: t("This deletes the branch on the server, for everyone who uses it."),
          confirm: t("Delete"),
          danger: true,
          run: () =>
            runOperation(path, t("Delete on {remote}", { remote }), {
              kind: "delete_remote_branch",
              name,
            }),
        }),
    });
  }
  if (!branch.remote) {
    actions.push({
      label: t("Rename…"),
      run: () =>
        askName(t("Rename {name}", { name }), name, (to) => {
          void runGit(t("Rename"), () =>
            commands.gitBranch(path, { kind: "rename", from: name, to }),
          );
        }),
    });
    if (!branch.current) {
      actions.push({
        label: t("Delete…"),
        danger: true,
        run: () =>
          setGitAsk({
            title: t("Delete branch {name}?", { name }),
            confirm: t("Delete"),
            danger: true,
            run: () => void deleteBranch(path, name),
          }),
      });
    }
  }
  return actions;
}

export function tagActions(path: string, tag: TagView, current: string | null): GitAction[] {
  const name = tag.name;
  return [
    { label: t("New branch from {name}…", { name }), run: () => newBranch(path, name) },
    ...(current
      ? [
          {
            label: t("Merge {name} into {current}", { name, current }),
            run: () => runOperation(path, t("Merge"), { kind: "merge", branch: name }),
          },
        ]
      : []),
    {
      label: t("Delete…"),
      danger: true,
      run: () =>
        setGitAsk({
          title: t("Delete tag {name}?", { name }),
          body: t("Only here: a tag already pushed stays on the remote."),
          confirm: t("Delete"),
          danger: true,
          run: () =>
            void runGit(
              t("Delete"),
              () => commands.gitTag(path, { kind: "delete", name }),
              t("Tag {name} deleted", { name }),
            ),
        }),
    },
  ];
}

export function stashActions(path: string, stash: StashView): GitAction[] {
  const { index, commit } = stash;
  // Its number now belongs to the next stash: show the changes instead.
  const leave = (ok: boolean) => ok && setGitPlace({ kind: "changes" });
  return [
    {
      label: t("Apply and delete the stash"),
      run: () =>
        void runGit(
          t("Apply"),
          () => commands.gitStash(path, { kind: "pop", index, commit }),
          t("Applied"),
        ).then(leave),
    },
    {
      label: t("Apply and keep the stash"),
      run: () =>
        void runGit(
          t("Apply"),
          () => commands.gitStash(path, { kind: "apply", index, commit }),
          t("Applied"),
        ),
    },
    {
      label: t("Delete…"),
      danger: true,
      run: () =>
        setGitAsk({
          title: t("Delete the stash “{name}”?", { name: stash.message }),
          body: t("Its changes are lost."),
          confirm: t("Delete"),
          danger: true,
          run: () =>
            void runGit(t("Delete"), () =>
              commands.gitStash(path, { kind: "drop", index, commit }),
            ).then(leave),
        }),
    },
  ];
}

export function stashAll(path: string): void {
  askName(
    t("Stash all changes"),
    "",
    (message) => {
      void runGit(
        t("Stash"),
        () => commands.gitStash(path, { kind: "push", message }),
        t("Changes put aside"),
      );
    },
    { label: t("Message (optional)") },
  );
}

export function commitActions(
  path: string,
  commit: CommitView,
  current: string | null,
  files: readonly string[],
  blame: (file: string) => void,
): GitAction[] {
  const target = current ?? t("Detached HEAD");
  return [
    {
      label: t("Cherry-pick onto {current}", { current: target }),
      run: () => runOperation(path, t("Cherry-pick"), { kind: "cherry_pick", commit: commit.id }),
    },
    {
      label: t("Revert this commit"),
      run: () => runOperation(path, t("Revert"), { kind: "revert", commit: commit.id }),
    },
    { label: t("New branch here…"), run: () => newBranch(path, commit.id) },
    { label: t("New tag here…"), run: () => newTag(path, commit.id) },
    ...files.map((file) => ({
      label: t("Blame {path}", { path: file }),
      run: () => blame(file),
    })),
  ];
}

export function discard(path: string, file: string): void {
  setGitAsk({
    title: t("Discard changes to {path}?", { path: file }),
    body: t("The changes not staged are lost; a new file is deleted. This can't be undone."),
    confirm: t("Discard"),
    danger: true,
    run: () => void runGit(t("Discard"), () => commands.gitDiscard(path, [file])),
  });
}
