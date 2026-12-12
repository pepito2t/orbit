import Archive from "lucide-solid/icons/archive";
import AtSign from "lucide-solid/icons/at-sign";
import ChevronRight from "lucide-solid/icons/chevron-right";
import CircleUser from "lucide-solid/icons/circle-user";
import Eye from "lucide-solid/icons/eye";
import FileDiff from "lucide-solid/icons/file-diff";
import Folder from "lucide-solid/icons/folder";
import FolderPlus from "lucide-solid/icons/folder-plus";
import GitBranch from "lucide-solid/icons/git-branch";
import History from "lucide-solid/icons/git-commit-vertical";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Inbox from "lucide-solid/icons/inbox";
import Server from "lucide-solid/icons/server";
import Tag from "lucide-solid/icons/tag";
import Workflow from "lucide-solid/icons/workflow";
import X from "lucide-solid/icons/x";
import { createMemo, createResource, createSignal, type JSX, Match, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import fourchetteIcon from "../assets/fourchette.svg";
import {
  type BranchView,
  commands,
  type ForgeAccountView,
  type ForgeItemView,
  type RepoEntry,
  type StashView,
  type TagView,
} from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { List } from "../ui/List";
import { dataVersion, ready } from "./blocks";
import {
  activeForgeAccount,
  forgeAccount,
  INBOX_LABEL,
  INVOLVEMENT_LABELS,
  reposByAccount,
  setForgeAccount,
  switchableForges,
} from "./forges";
import {
  branchActions,
  closeRepo,
  type GitPlace,
  gitRepo,
  gitVersion,
  inRepoTab,
  remoteHost,
  requestRepoAdd,
  setGitPlace,
  showActions,
  shownPlace,
  showRepo,
  stashActions,
  tagActions,
} from "./git";
import { openExternal } from "./links";
import { persistedSet } from "./persisted-set";
import { focusPaneElement } from "./state";

/** The sidebar list's label: `b` in the Forges module focuses it. */
export const GIT_SIDEBAR_LABEL = "Forges and repos";

type Entry = { key: string; section: string } & (
  | { kind: "inbox"; involvement?: string; label: string; count: number }
  | { kind: "pulls"; repos: readonly string[]; count: number }
  | { kind: "changes" }
  | { kind: "pipelines" }
  | { kind: "history" }
  | { kind: "branch"; branch: BranchView; label: string; nested?: boolean }
  | { kind: "remote"; name: string; open: boolean; count: number }
  | { kind: "tag"; tag: TagView }
  | { kind: "stash"; stash: StashView }
  | { kind: "repo"; repo: RepoEntry; active: boolean }
  /** `account` null: every account. */
  | { kind: "account"; account: ForgeAccountView | null; count: number; active: boolean }
  | { kind: "forgeRepo"; account: string; repo: string; count: number }
  | { kind: "add"; how: "local" | "ssh" }
);

/** Rows that act on a click instead of showing a place. */
type ActionEntry = Extract<Entry, { kind: "remote" | "repo" | "add" | "account" }>;
const acts = (entry: Entry): entry is ActionEntry =>
  entry.kind === "remote" ||
  entry.kind === "repo" ||
  entry.kind === "add" ||
  entry.kind === "account";

function placeKey(place: GitPlace): string {
  switch (place.kind) {
    case "inbox":
      if (place.forgeRepo) return `forge-repo:${forgeAccount() ?? ""}:${place.forgeRepo}`;
      return place.repos ? "pulls" : `inbox:${place.involvement ?? ""}`;
    case "review":
      return place.from ? placeKey(place.from) : "inbox:";
    case "changes":
      return "changes";
    case "pipelines":
      return "pipelines";
    case "stash":
      return `stash:${place.index}`;
    case "history":
      return place.ref ?? "history";
  }
}

function placeOf(entry: Exclude<Entry, ActionEntry>): GitPlace {
  switch (entry.kind) {
    case "inbox":
      return { kind: "inbox", involvement: entry.involvement };
    case "pulls":
      return { kind: "inbox", repos: entry.repos };
    case "forgeRepo":
      return { kind: "inbox", forgeRepo: entry.repo };
    case "changes":
      return { kind: "changes" };
    case "pipelines":
      return { kind: "pipelines" };
    case "history":
      return { kind: "history" };
    case "branch":
      return { kind: "history", commit: entry.branch.commit, ref: entry.key };
    case "tag":
      return { kind: "history", commit: entry.tag.commit, ref: entry.key };
    case "stash":
      return {
        kind: "stash",
        index: entry.stash.index,
        commit: entry.stash.commit,
        message: entry.stash.message,
      };
  }
}

const INVOLVEMENT_ICONS: Record<string, typeof Inbox> = {
  review_requested: Eye,
  assigned: CircleUser,
  authored: GitPullRequest,
  mentioned: AtSign,
};

/** The inbox's own places: every account's PRs and issues, not one repo's. */
const inInbox = (place: GitPlace): boolean => !inRepoTab(place);

const [collapsedRemotes, toggleRemote] = persistedSet("orbit.git.collapsed-remotes");

/**
 * The Forges sidebar follows the tab: the forge inbox by involvement, or the active repo's
 * sections (changes, its PRs and issues, history, branches, remotes, tags and stashes).
 */
export function GitSidebar(): JSX.Element {
  const [inbox] = createResource(dataVersion, () => commands.forgeInbox(null));
  const [accounts] = createResource(dataVersion, () => commands.forgeAccounts());
  const [refs] = createResource(
    () => (gitRepo() ? { repo: gitRepo() as string, version: gitVersion() } : false),
    ({ repo }) => commands.gitRefs(repo),
  );
  const [repos] = createResource(
    () => [gitVersion(), gitRepo()] as const,
    () => commands.gitRepos(),
  );
  const current = () =>
    ready(refs)?.branches.find((branch) => branch.current && !branch.remote)?.name ?? null;
  const repoEntries = (): Entry[] => {
    const local = t("Repositories");
    const ssh = t("Repos over SSH");
    const entry = (repo: RepoEntry, section: string): Entry => ({
      key: `repo:${repo.path}`,
      section,
      kind: "repo",
      repo,
      active: repo.path === gitRepo() && !inInbox(shownPlace()),
    });
    const known = ready(repos) ?? [];
    return [
      ...known.filter((repo) => !remoteHost(repo.path)).map((repo) => entry(repo, local)),
      { key: "add:local", section: local, kind: "add", how: "local" },
      ...known.filter((repo) => remoteHost(repo.path)).map((repo) => entry(repo, ssh)),
      { key: "add:ssh", section: ssh, kind: "add", how: "ssh" },
    ];
  };
  /** Each linked account, then the repos where it has items: picking one narrows the inbox. */
  const accountEntries = (items: readonly ForgeItemView[]): Entry[] => {
    const linked = ready(accounts) ?? [];
    if (linked.length === 0) return [];
    const section = t("Accounts");
    const active = activeForgeAccount(switchableForges(linked));
    const byAccount = reposByAccount(items);
    const list: Entry[] = [];
    if (linked.length > 1)
      list.push({
        key: "account:",
        section,
        kind: "account",
        account: null,
        count: items.length,
        active: active === null,
      });
    for (const account of linked) {
      const repos = byAccount.get(account.id) ?? [];
      list.push({
        key: `account:${account.id}`,
        section,
        kind: "account",
        account,
        count: repos.reduce((sum, entry) => sum + entry.count, 0),
        active: active === account.id,
      });
      for (const { repo, count } of repos)
        list.push({
          key: `forge-repo:${account.id}:${repo}`,
          section,
          kind: "forgeRepo",
          account: account.id,
          repo,
          count,
        });
    }
    return list;
  };

  const entries = createMemo<Entry[]>(() => {
    const items = ready(inbox) ?? [];
    const section = t(INBOX_LABEL);
    const inboxEntries: Entry[] = [
      { key: "inbox:", section, kind: "inbox", label: "All", count: items.length },
    ];
    for (const [involvement, label] of Object.entries(INVOLVEMENT_LABELS)) {
      const count = items.filter((item) => item.involvement === involvement).length;
      if (count > 0)
        inboxEntries.push({
          key: `inbox:${involvement}`,
          section,
          kind: "inbox",
          involvement,
          label,
          count,
        });
    }
    const path = gitRepo();
    const loaded = ready(refs);
    if (!path || inInbox(shownPlace()))
      return [...inboxEntries, ...accountEntries(items), ...repoEntries()];
    const name = path.split(/[\\/]/).pop() ?? path;
    const list: Entry[] = [{ key: "changes", section: name, kind: "changes" }];
    const repos = (loaded?.forge_repos ?? []).map((repo) => repo.toLowerCase());
    const pulls = items.filter((item) => repos.includes(item.repo.toLowerCase())).length;
    if (pulls > 0) list.push({ key: "pulls", section: name, kind: "pulls", repos, count: pulls });
    if (repos.length > 0) list.push({ key: "pipelines", section: name, kind: "pipelines" });
    list.push({ key: "history", section: name, kind: "history" });
    if (!loaded) return list;
    for (const branch of loaded.branches.filter((entry) => !entry.remote)) {
      list.push({
        key: `branch:${branch.name}`,
        section: t("Branches"),
        kind: "branch",
        branch,
        label: branch.name,
      });
    }
    // Every remote shows, even before its first fetch, as a folder of its branches.
    for (const remote of loaded.remotes) {
      const prefix = `${remote}/`;
      const branches = loaded.branches.filter(
        (entry) => entry.remote && entry.name.startsWith(prefix),
      );
      const open = !collapsedRemotes().has(remote);
      const section = t("Remotes");
      list.push({
        key: `remotes:${remote}`,
        section,
        kind: "remote",
        name: remote,
        open,
        count: branches.length,
      });
      if (!open) continue;
      for (const branch of branches) {
        list.push({
          key: `remote:${branch.name}`,
          section,
          kind: "branch",
          branch,
          label: branch.name.slice(prefix.length),
          nested: true,
        });
      }
    }
    for (const tag of loaded.tags) {
      list.push({ key: `tag:${tag.name}`, section: t("Tags"), kind: "tag", tag });
    }
    for (const stash of loaded.stashes) {
      list.push({ key: `stash:${stash.index}`, section: t("Stashes"), kind: "stash", stash });
    }
    return [...list, ...repoEntries()];
  });
  // A remote folder, a repo or an add row is no place of its own: the cursor rests on it.
  const [folderCursor, setFolderCursor] = createSignal<string | null>(null);
  const selected = () => {
    const folder = entries().findIndex((entry) => entry.key === folderCursor());
    if (folder >= 0) return folder;
    const place = shownPlace();
    const at = entries().findIndex((entry) => entry.key === placeKey(place));
    // A renamed or deleted branch: still in the history.
    const fallback = place.kind === "history" ? "history" : "inbox:";
    return at >= 0
      ? at
      : Math.max(
          0,
          entries().findIndex((entry) => entry.key === fallback),
        );
  };

  const act = (entry: ActionEntry) => {
    if (entry.kind === "remote") toggleRemote(entry.name);
    else if (entry.kind === "repo") showRepo(entry.repo.path);
    else if (entry.kind === "account") {
      setForgeAccount(entry.account?.id ?? null);
      setGitPlace({ kind: "inbox" });
    } else requestRepoAdd(entry.how);
  };
  const showRepoActions = (repo: RepoEntry) =>
    showActions(repo.name, [
      { label: t("Remove from Orbit"), danger: true, run: () => void closeRepo(repo) },
    ]);
  const open = (index: number) => {
    const entry = entries()[index];
    if (entry?.kind === "repo") return showRepoActions(entry.repo);
    if (entry && acts(entry)) return act(entry);
    const path = gitRepo();
    if (!entry || !path) return;
    if (entry.kind === "branch")
      showActions(
        entry.branch.name,
        branchActions(path, entry.branch, current(), ready(refs)?.remotes),
      );
    else if (entry.kind === "tag")
      showActions(entry.tag.name, tagActions(path, entry.tag, current()));
    else if (entry.kind === "stash")
      showActions(entry.stash.message, stashActions(path, entry.stash));
    else focusPaneElement();
  };

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: `a` bubbles up from the list inside */}
      <div
        class="-mx-2 min-h-0 flex-1"
        onKeyDown={(event) => {
          if (event.key !== "a" || event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          open(selected());
        }}
      >
        <List
          items={entries()}
          label={t(GIT_SIDEBAR_LABEL)}
          rowHeight={30}
          selectedIndex={selected()}
          onSelect={(index) => {
            const entry = entries()[index];
            if (!entry) return;
            if (acts(entry)) return setFolderCursor(entry.key);
            setFolderCursor(null);
            if (entry.kind === "forgeRepo") setForgeAccount(entry.account);
            setGitPlace(placeOf(entry));
          }}
          onRowClick={(index) => {
            const entry = entries()[index];
            if (entry && acts(entry)) act(entry);
          }}
          onOpen={open}
          sectionOf={(entry) => entry.section}
          onRowMenu={(index) => {
            const kind = entries()[index]?.kind;
            if (kind === "branch" || kind === "tag" || kind === "stash" || kind === "repo")
              open(index);
          }}
          renderRow={(entry) => <SidebarRow entry={entry} />}
        />
      </div>
      <FourchetteCredit />
    </>
  );
}

function SidebarRow(props: { entry: Entry }): JSX.Element {
  const icon = "shrink-0 text-muted";
  return (
    <div class="group/row flex w-full min-w-0 items-center gap-2 text-row">
      <Switch>
        <Match when={props.entry.kind === "inbox" && props.entry}>
          {(entry) => (
            <>
              <Dynamic
                component={INVOLVEMENT_ICONS[entry().involvement ?? ""] ?? Inbox}
                size={14}
                class={icon}
              />
              <span class="truncate">{t(entry().label)}</span>
              <Count value={entry().count} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "pulls" && props.entry}>
          {(entry) => (
            <>
              <GitPullRequest size={14} class={icon} />
              <span class="truncate">{t(INBOX_LABEL)}</span>
              <Count value={entry().count} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "changes"}>
          <FileDiff size={14} class={icon} />
          <span class="truncate">{t("Changes")}</span>
        </Match>
        <Match when={props.entry.kind === "pipelines"}>
          <Workflow size={14} class={icon} />
          <span class="truncate">{t("CI/CD")}</span>
        </Match>
        <Match when={props.entry.kind === "history"}>
          <History size={14} class={icon} />
          <span class="truncate">{t("History")}</span>
        </Match>
        <Match when={props.entry.kind === "repo" && props.entry}>
          {(entry) => (
            <>
              <Show
                when={remoteHost(entry().repo.path)}
                fallback={<Folder size={14} class={icon} />}
              >
                <span role="img" aria-label={t("Remote")} title={t("Remote")} class="flex">
                  <Server size={14} class={icon} />
                </span>
              </Show>
              <span class="truncate" classList={{ "font-semibold": entry().active }}>
                {entry().repo.name}
              </span>
              <button
                type="button"
                tabindex="-1"
                aria-label={t("Remove {name} from Orbit", { name: entry().repo.name })}
                title={t("Remove from Orbit: the folder stays")}
                onClick={(event) => {
                  event.stopPropagation();
                  void closeRepo(entry().repo);
                }}
                class="ml-auto hidden size-5 shrink-0 items-center justify-center rounded-key text-muted hover:bg-hover hover:text-text group-hover/row:flex"
              >
                <X size={12} />
              </button>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "account" && props.entry}>
          {(entry) => (
            <Show
              when={entry().account}
              fallback={
                <>
                  <Inbox size={14} class={icon} />
                  <span class="truncate" classList={{ "font-semibold": entry().active }}>
                    {t("All accounts")}
                  </span>
                  <Count value={entry().count} />
                </>
              }
            >
              {(account) => (
                <>
                  <Avatar name={account().login} src={account().avatar} size={16} />
                  <span class="truncate" classList={{ "font-semibold": entry().active }}>
                    @{account().login}
                  </span>
                  <Count value={entry().count} />
                </>
              )}
            </Show>
          )}
        </Match>
        <Match when={props.entry.kind === "forgeRepo" && props.entry}>
          {(entry) => (
            <>
              <span class="w-4 shrink-0" />
              <GitBranch size={14} class={icon} />
              <span class="truncate font-mono text-mono">{entry().repo}</span>
              <Count value={entry().count} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "add" && props.entry}>
          {(entry) => (
            <>
              <Show when={entry().how === "ssh"} fallback={<FolderPlus size={14} class={icon} />}>
                <Server size={14} class={icon} />
              </Show>
              <span class="truncate text-muted">
                {entry().how === "ssh" ? t("Add a remote folder (SSH)…") : t("Add a local folder…")}
              </span>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "remote" && props.entry}>
          {(entry) => (
            <>
              <ChevronRight
                size={12}
                aria-hidden="true"
                class="shrink-0 text-muted transition-transform"
                classList={{ "rotate-90": entry().open }}
              />
              <Folder size={14} class={icon} />
              <span class="truncate">{entry().name}</span>
              <Count value={entry().count} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "branch" && props.entry}>
          {(entry) => (
            <>
              <Show when={entry().nested}>
                <span class="w-5 shrink-0" />
              </Show>
              <GitBranch size={14} class={icon} />
              <span class="truncate" classList={{ "font-semibold": entry().branch.current }}>
                {entry().label}
              </span>
              <Show when={entry().branch.current}>
                <span
                  role="img"
                  aria-label={t("Current branch")}
                  title={t("Current branch")}
                  class="ml-auto size-1.5 shrink-0 rounded-full bg-accent"
                />
              </Show>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "tag" && props.entry}>
          {(entry) => (
            <>
              <Tag size={14} class={icon} />
              <span class="truncate" title={entry().tag.message}>
                {entry().tag.name}
              </span>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "stash" && props.entry}>
          {(entry) => (
            <>
              <Archive size={14} class={icon} />
              <span class="truncate" title={entry().stash.message}>
                {entry().stash.message}
              </span>
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}

function Count(props: { value: number }): JSX.Element {
  return (
    <Show when={props.value > 0}>
      <span class="ml-auto shrink-0 font-mono text-mono text-muted tabular-nums">
        {props.value}
      </span>
    </Show>
  );
}

const FOURCHETTE_URL = "https://github.com/dovatgabriel/fourchette";

/** The Git client Orbit's repo views take after (MIT). */
function FourchetteCredit(): JSX.Element {
  return (
    <button
      type="button"
      title={t("Inspired by Fourchette: open its repo")}
      onClick={() => openExternal(FOURCHETTE_URL)}
      class="flex h-7 shrink-0 items-center gap-2 rounded-key px-2 text-meta text-muted hover:bg-hover hover:text-text"
    >
      <img src={fourchetteIcon} alt="" class="size-4 rounded" />
      <span>Fourchette</span>
    </button>
  );
}
