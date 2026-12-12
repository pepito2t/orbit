import Archive from "lucide-solid/icons/archive";
import AtSign from "lucide-solid/icons/at-sign";
import ChevronRight from "lucide-solid/icons/chevron-right";
import CircleUser from "lucide-solid/icons/circle-user";
import Eye from "lucide-solid/icons/eye";
import Folder from "lucide-solid/icons/folder";
import FolderPlus from "lucide-solid/icons/folder-plus";
import GitBranch from "lucide-solid/icons/git-branch";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Inbox from "lucide-solid/icons/inbox";
import Plus from "lucide-solid/icons/plus";
import History from "lucide-solid/icons/rotate-ccw-clock";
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
  type StatusView,
  type TagView,
} from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { List } from "../ui/List";
import { openApps } from "./AppsSettings";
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

/** "Git" over a local repo's views, "Forges" over the inbox and a repo over SSH. */
export const gitSidebarTitle = (): string =>
  gitRepo() && inRepoTab(shownPlace()) ? t("Git") : t("Forges");

/** `section` undefined: a row above every heading (the module's own places). */
type Entry = { key: string; section?: string } & (
  | { kind: "inbox"; involvement?: string; label: string; count: number }
  | { kind: "pulls"; repos: readonly string[]; count: number }
  | { kind: "changes"; count: number }
  | { kind: "pipelines" }
  | { kind: "history" }
  | { kind: "branches"; branch: BranchView }
  | { kind: "branch"; branch: BranchView; label: string; nested?: boolean }
  | { kind: "remote"; name: string; open: boolean; count: number }
  | { kind: "tag"; tag: TagView }
  | { kind: "stash"; stash: StashView }
  | { kind: "repo"; repo: RepoEntry; active: boolean; status?: StatusView | null }
  | { kind: "account"; account: ForgeAccountView; count: number; repos: number; active: boolean }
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
    case "overview":
      return `repo:${gitRepo() ?? ""}`;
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
    case "branches":
      return { kind: "history", commit: entry.branch.commit, ref: `branch:${entry.branch.name}` };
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
  // Local repos only: each status over SSH would cost a round trip to the server.
  const [statuses] = createResource(
    () => ({ known: (ready(repos) ?? []).filter((repo) => !remoteHost(repo.path)) }),
    ({ known }) =>
      Promise.all(
        known.map((repo) =>
          commands.gitStatus(repo.path).then(
            (status): [string, StatusView | null] => [repo.path, status],
            (failure: unknown): [string, StatusView | null] => {
              console.warn("git status failed for the sidebar", failure);
              return [repo.path, null];
            },
          ),
        ),
      ).then((pairs) => new Map(pairs)),
  );
  const current = () =>
    ready(refs)?.branches.find((branch) => branch.current && !branch.remote) ?? null;
  const repoEntries = (): Entry[] => {
    const local = t("Repositories");
    const ssh = t("Repos over SSH");
    const entry = (repo: RepoEntry, section: string): Entry => ({
      key: `repo:${repo.path}`,
      section,
      kind: "repo",
      repo,
      active: repo.path === gitRepo(),
      status: ready(statuses)?.get(repo.path),
    });
    const known = ready(repos) ?? [];
    const locals = known.filter((repo) => !remoteHost(repo.path));
    const remotes = known.filter((repo) => remoteHost(repo.path));
    // A section's `+` adds more; while it is empty, a row says how.
    return [
      ...locals.map((repo) => entry(repo, local)),
      ...(locals.length === 0
        ? [{ key: "add:local", section: local, kind: "add", how: "local" } as const]
        : []),
      ...remotes.map((repo) => entry(repo, ssh)),
      ...(remotes.length === 0
        ? [{ key: "add:ssh", section: ssh, kind: "add", how: "ssh" } as const]
        : []),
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
    for (const account of linked) {
      const repos = byAccount.get(account.id) ?? [];
      list.push({
        key: `account:${account.id}`,
        section,
        kind: "account",
        account,
        count: repos.reduce((sum, entry) => sum + entry.count, 0),
        repos: repos.length,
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
    const inboxEntries: Entry[] = [
      { key: "inbox:", kind: "inbox", label: "All", count: items.length },
    ];
    for (const [involvement, label] of Object.entries(INVOLVEMENT_LABELS)) {
      inboxEntries.push({
        key: `inbox:${involvement}`,
        kind: "inbox",
        involvement,
        label,
        count: items.filter((item) => item.involvement === involvement).length,
      });
    }
    const path = gitRepo();
    const loaded = ready(refs);
    if (!path || inInbox(shownPlace()))
      return [...inboxEntries, ...accountEntries(items), ...repoEntries()];
    const changed = (ready(statuses)?.get(path)?.files ?? []).length;
    const list: Entry[] = [{ key: "changes", kind: "changes", count: changed }];
    list.push({ key: "history", kind: "history" });
    const head = current();
    if (head) list.push({ key: `branch:${head.name}`, kind: "branches", branch: head });
    const forgeRepos = (loaded?.forge_repos ?? []).map((repo) => repo.toLowerCase());
    const pulls = items.filter((item) => forgeRepos.includes(item.repo.toLowerCase())).length;
    if (pulls > 0) list.push({ key: "pulls", kind: "pulls", repos: forgeRepos, count: pulls });
    if (forgeRepos.length > 0) list.push({ key: "pipelines", kind: "pipelines" });
    list.push({ key: "inbox:", kind: "inbox", label: "Forges inbox", count: items.length });
    if (shownPlace().kind === "changes") return [...list, ...repoEntries()];
    if (!loaded) return list;
    for (const branch of loaded.branches.filter((entry) => !entry.remote)) {
      // The current branch's row is the Branches entry above.
      if (branch.current) continue;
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
    return list;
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
      setForgeAccount(entry.account.id);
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
    if (entry.kind === "branch" || entry.kind === "branches")
      showActions(
        entry.branch.name,
        branchActions(path, entry.branch, current()?.name ?? null, ready(refs)?.remotes),
      );
    else if (entry.kind === "tag")
      showActions(entry.tag.name, tagActions(path, entry.tag, current()?.name ?? null));
    else if (entry.kind === "stash")
      showActions(entry.stash.message, stashActions(path, entry.stash));
    else focusPaneElement();
  };

  /** A heading, and on the accounts and repo sections a `+` that adds one more. */
  const SectionTitle = (props: { section: string }) => {
    const add = (): { label: string; run: () => void } | null => {
      if (props.section === t("Accounts"))
        return { label: t("Link GitHub or GitLab in Apps"), run: () => openApps("github") };
      if (props.section === t("Repositories"))
        return { label: t("Add a local folder…"), run: () => requestRepoAdd("local") };
      if (props.section === t("Repos over SSH"))
        return { label: t("Add a remote folder (SSH)…"), run: () => requestRepoAdd("ssh") };
      return null;
    };
    return (
      <span class="flex w-full items-center gap-1.5">
        {props.section}
        <Show when={props.section === t("Accounts") && (ready(accounts) ?? []).length > 1}>
          <span class="font-mono text-mono normal-case">{(ready(accounts) ?? []).length}</span>
        </Show>
        <Show when={add()}>
          {(action) => (
            <button
              type="button"
              tabindex="-1"
              aria-label={action().label}
              title={action().label}
              onClick={() => action().run()}
              class="pointer-events-auto ml-auto flex size-5 items-center justify-center rounded-key text-accent hover:bg-hover"
            >
              <Plus size={13} />
            </button>
          )}
        </Show>
      </span>
    );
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
          rowHeight={32}
          rowHeightOf={(entry) => (entry.kind === "repo" ? 44 : undefined)}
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
          renderSection={(section) => <SectionTitle section={section} />}
          onRowMenu={(index) => {
            const kind = entries()[index]?.kind;
            if (
              kind === "branch" ||
              kind === "branches" ||
              kind === "tag" ||
              kind === "stash" ||
              kind === "repo"
            )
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
        <Match when={props.entry.kind === "changes" && props.entry}>
          {(entry) => (
            <>
              <GitPullRequest size={14} class={icon} />
              <span class="truncate">{t("Changes")}</span>
              <Count value={entry().count} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "pipelines"}>
          <Workflow size={14} class={icon} />
          <span class="truncate">{t("CI/CD")}</span>
        </Match>
        <Match when={props.entry.kind === "history"}>
          <History size={14} class={icon} />
          <span class="truncate">{t("History")}</span>
        </Match>
        <Match when={props.entry.kind === "branches"}>
          <GitBranch size={14} class={icon} />
          <span class="truncate">{t("Branches")}</span>
        </Match>
        <Match when={props.entry.kind === "repo" && props.entry}>
          {(entry) => <RepoRow repo={entry().repo} status={entry().status} />}
        </Match>
        <Match when={props.entry.kind === "account" && props.entry}>
          {(entry) => (
            <>
              <Avatar name={entry().account.login} src={entry().account.avatar} size={16} />
              <span class="truncate font-medium" classList={{ "font-semibold": entry().active }}>
                @{entry().account.login}
              </span>
              <span class="ml-auto shrink-0 text-meta text-muted">
                {entry().repos === 1 ? t("1 repo") : t("{count} repos", { count: entry().repos })}
              </span>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "forgeRepo" && props.entry}>
          {(entry) => (
            <>
              <span class="w-3 shrink-0" />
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
              <span class="truncate font-mono text-mono">{entry().label}</span>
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

/** A repo on two lines: its name and branch, then how it stands (or, over SSH, its host). */
function RepoRow(props: { repo: RepoEntry; status?: StatusView | null }): JSX.Element {
  const host = () => remoteHost(props.repo.path);
  const name = () => (host() ? props.repo.path.split("/").filter(Boolean).pop() : props.repo.name);
  const standing = () => {
    const status = props.status;
    if (!status) return null;
    if (status.behind > 0) return t("{count} commits behind", { count: status.behind });
    if (status.ahead > 0) return t("{count} commits ahead", { count: status.ahead });
    return t("up to date");
  };
  return (
    <>
      <Show
        when={host()}
        fallback={<GitBranch size={14} class="shrink-0 self-start mt-0.5 text-muted" />}
      >
        <Server size={14} class="mt-0.5 shrink-0 self-start text-muted" />
      </Show>
      <span class="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
        <span class="flex min-w-0 items-center gap-2">
          <span class="truncate" classList={{ "font-mono text-mono": Boolean(host()) }}>
            {name()}
          </span>
          <Show
            when={host()}
            fallback={
              <span class="ml-auto shrink-0 truncate font-mono text-mono text-muted">
                {props.status?.branch ?? ""}
              </span>
            }
          >
            <span class="ml-auto shrink-0 rounded-full bg-hover px-1.5 font-mono text-mono text-muted">
              git
            </span>
          </Show>
        </span>
        <span class="flex min-w-0 items-center gap-1 text-meta text-muted">
          <Show
            when={host()}
            fallback={
              <Show when={standing()}>
                {(text) => (
                  <>
                    <span
                      class="size-1.5 shrink-0 rounded-full"
                      classList={{
                        "bg-success": (props.status?.behind ?? 0) === 0,
                        "bg-warning": (props.status?.behind ?? 0) > 0,
                      }}
                    />
                    <span class="truncate">{text()}</span>
                  </>
                )}
              </Show>
            }
          >
            {(sshHost) => <span class="truncate">{sshHost()}</span>}
          </Show>
        </span>
      </span>
      <button
        type="button"
        tabindex="-1"
        aria-label={t("Remove {name} from Orbit", { name: props.repo.name })}
        title={t("Remove from Orbit: the folder stays")}
        onClick={(event) => {
          event.stopPropagation();
          void closeRepo(props.repo);
        }}
        class="hidden size-5 shrink-0 items-center justify-center rounded-key text-muted hover:bg-hover hover:text-text group-hover/row:flex"
      >
        <X size={12} />
      </button>
    </>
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
