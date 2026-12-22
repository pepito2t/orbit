import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { Show } from "solid-js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommitView, ForgeItemView, RefsView, StatusView } from "../bindings";
import { setForgeAccount } from "./forges";
import { GitSidebar } from "./GitSidebar";
import { GitView } from "./GitView";
import { gitPlace, gitRepo, openReview, setGitPlace, setGitRepo } from "./git";
import { setSidebarOpen, sidebarOpen } from "./state";

beforeEach(() => setGitPlace({ kind: "changes" }));

afterEach(() => {
  clearMocks();
  setGitRepo(null);
});

const pull = (number: number, repo: string, involvement: string): ForgeItemView => ({
  block_id: `b${number}`,
  account_id: "a1",
  account_login: "thomas",
  host: "github.com",
  kind: "pull_request",
  title: `PR ${number}`,
  repo,
  number,
  state: "open",
  url: `https://github.com/${repo}/pull/${number}`,
  author: "camille",
  involvement,
  ci: null,
  labels: [],
  updated_at: new Date().toISOString(),
  additions: null,
  deletions: null,
  in_inbox: true,
});

const ACCOUNT = {
  id: "a1",
  kind: "github",
  host: "github.com",
  login: "thomas",
  name: null,
  avatar: null,
  last_sync_at: null,
  last_error: null,
  reconnect: false,
  from_cli: false,
};

const commit = (id: string, subject: string): CommitView => ({
  id,
  short: id.slice(0, 7),
  parents: [],
  author: "Camille",
  at: 1796600000,
  subject,
  refs: [],
  column: 0,
  above: [],
  below: [],
  width: 1,
});

const refs: RefsView = {
  branches: [
    { name: "main", current: true, remote: false, upstream: null, commit: "aaaa111", ahead: 0 },
    { name: "feature", current: false, remote: false, upstream: null, commit: "bbbb222", ahead: 0 },
    {
      name: "origin/main",
      current: false,
      remote: true,
      upstream: null,
      commit: "aaaa111",
      ahead: 0,
    },
  ],
  remotes: ["origin"],
  remote_urls: [{ name: "origin", url: "git@github.com:orbit/app.git" }],
  forge_repos: ["orbit/app"],
  tags: [{ name: "v1", commit: "aaaa111", message: "" }],
  stashes: [{ index: 0, commit: "5a5h", message: "On main: wip", at: 0 }],
  fetched_at: null,
};

function mockGit(
  status: Partial<StatusView> = {},
  calls: unknown[] = [],
  forge: { inbox: ForgeItemView[]; accounts: unknown[] } = { inbox: [], accounts: [] },
  gitRefs: RefsView = refs,
  repos = [
    { path: "/r/orbit", name: "orbit" },
    { path: "/r/site", name: "site" },
  ],
) {
  mockIPC((command, args) => {
    calls.push([command, args]);
    if (command === "forge_inbox") return forge.inbox;
    if (command === "forge_repo_items")
      return forge.inbox.filter((item) => item.repo === "orbit/app");
    if (command === "forge_accounts") return forge.accounts;
    if (command === "git_repos") return repos;
    if (command === "add_git_repo")
      return (args as { trusted: boolean }).trusted
        ? { kind: "added", entry: { path: "/r/new", name: "new" } }
        : { kind: "untrusted", path: "/r/new", runs: ["filter.x.clean"] };
    if (command === "git_status") {
      return {
        branch: "main",
        upstream: null,
        ahead: 0,
        behind: 0,
        files: [],
        operation: null,
        ...status,
      };
    }
    if (command === "git_refs") return gitRefs;
    if (command === "git_line_counts")
      return (args as { staged: boolean }).staged ? [] : [{ path: "b.ts", added: 4, removed: 1 }];
    if (command === "git_log") return [commit("aaaa111", "Premier"), commit("bbbb222", "Feature")];
    if (command === "git_operation") return "done";
    if (["forge_item", "forge_review", "forge_item_detail"].includes(command)) return null;
    if (command === "git_diff") {
      const { file } = args as { file: string };
      return { path: file, old_path: null, binary: false, hunks: [] };
    }
    return [];
  });
}

const renderModule = () =>
  render(() => (
    <>
      <GitSidebar />
      <GitView paneIndex={0} focused />
    </>
  ));

/** Picks an item of a dropdown (the repo's `···`), maybe in a submenu. */
async function pick(menu: RegExp | string, item: string, submenu?: string): Promise<void> {
  // A dialog left open by the test before keeps `pointer-events: none` on the body a moment.
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  await user.click(await screen.findByRole("button", { name: menu }));
  if (submenu) {
    (await screen.findByRole("menuitem", { name: submenu })).focus();
    await user.keyboard("{ArrowRight}");
    (await screen.findByRole("menuitem", { name: item })).focus();
    await user.keyboard("{Enter}");
  } else await user.click(await screen.findByRole("menuitem", { name: item }));
  // The page stays inert until the menu has closed.
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

describe("Forges module", () => {
  it("names the repo and its branch over its changes, and switches repos with ] and [", async () => {
    mockGit();
    renderModule();
    const region = await screen.findByRole("region", { name: "Forges" });
    await waitFor(() => expect(gitRepo()).toBe("/r/orbit"));
    fireEvent.keyDown(region, { key: "1" });
    expect(await screen.findByText("main · orbit")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("region", { name: "Forges" }), { key: "]" });
    await waitFor(() => expect(gitRepo()).toBe("/r/site"));
    fireEvent.keyDown(screen.getByRole("region", { name: "Forges" }), { key: "[" });
    await waitFor(() => expect(gitRepo()).toBe("/r/orbit"));
  });

  it("keeps one sidebar, the inbox and the open repo's places, on every view", async () => {
    mockGit();
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    for (const place of [
      { kind: "inbox", repo: "/r/orbit" },
      { kind: "history" },
      { kind: "inbox", involvement: "assigned" },
    ] as const) {
      setGitPlace(place);
      await waitFor(() => expect(sidebar.textContent).toContain("History"));
      expect(sidebar.textContent).toContain("To review");
      expect(sidebar.textContent).toContain("site");
    }
    openReview("b1");
    expect(sidebar.textContent).toContain("History");
  });
  it("keeps the keys working on a clean repo and after switching views", async () => {
    mockGit();
    render(() => (
      <section data-pane-index="0" tabIndex={-1}>
        <GitView paneIndex={0} focused />
      </section>
    ));
    await screen.findByText("Nothing to commit.");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Nothing to commit."));
    fireEvent.keyDown(document.activeElement as Element, { key: "2" });
    const history = await screen.findByRole("listbox", { name: "History" });
    await waitFor(() => expect(document.activeElement).toBe(history));
    fireEvent.keyDown(history, { key: "]" });
    expect(gitRepo()).toBe("/r/site");
  });

  it("unfolds the local branches with their commits ahead; a branch jumps to its commit", async () => {
    mockGit({}, [], undefined, {
      ...refs,
      branches: refs.branches.map((entry) =>
        entry.name === "main" ? { ...entry, upstream: "origin/main", ahead: 2 } : entry,
      ),
    });
    setGitPlace({ kind: "history" });
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    fireEvent.click(await within(sidebar).findByRole("option", { name: "Branches" }));
    await waitFor(() => expect(sidebar.textContent).toContain("main↑2"));
    expect(sidebar.textContent).not.toContain("v1");
    fireEvent.click(within(sidebar).getByText("feature"));
    const selected = await screen.findByRole("option", { name: /Feature/, selected: true });
    expect(selected).toBeTruthy();
  });
  it("reaches a stash and what it can do from the repo menu", async () => {
    const calls: unknown[] = [];
    mockGit({}, calls);
    renderModule();
    await pick("Repo actions", "On main: wip", "Stashes");
    fireEvent.click(await screen.findByText("Apply and keep the stash"));
    await waitFor(() =>
      expect(calls).toContainEqual([
        "git_stash",
        { repo: "/r/orbit", action: { kind: "apply", index: 0, commit: "5a5h" } },
      ]),
    );
  });

  it("opens the repo's CI/CD from its menu", async () => {
    const calls: unknown[] = [];
    mockGit({}, calls);
    renderModule();
    await pick("Repo actions", "CI/CD");
    expect(await screen.findByText("No pipelines yet.")).toBeTruthy();
    expect(calls).toContainEqual(["forge_pipelines", { repo: "/r/orbit" }]);
  });

  it("offers what can be done with a branch, and merges it", async () => {
    const calls: unknown[] = [];
    mockGit({}, calls);
    setGitPlace({ kind: "history" });
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    fireEvent.click(await within(sidebar).findByRole("option", { name: "Branches" }));
    fireEvent.click(await screen.findByText("feature"));
    fireEvent.keyDown(sidebar, { key: "a" });
    const merge = await screen.findByText("Merge feature into main");
    expect(screen.getByText("Switch to feature")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("listbox", { name: "Actions" }), { key: "p" });
    expect(calls.some((call) => (call as [string])[0] === "git_remote")).toBe(false);
    fireEvent.click(merge);
    await waitFor(() =>
      expect(calls).toContainEqual([
        "git_operation",
        { repo: "/r/orbit", action: { kind: "merge", branch: "feature" } },
      ]),
    );
  });
  it("deletes a remote branch on the server after a confirmation", async () => {
    const calls: unknown[] = [];
    mockGit({}, calls, undefined, {
      ...refs,
      branches: [
        ...refs.branches,
        {
          name: "origin/feature/x",
          current: false,
          remote: true,
          upstream: null,
          commit: "bbbb222",
          ahead: 0,
        },
        {
          name: "origin/HEAD",
          current: false,
          remote: true,
          upstream: null,
          commit: "aaaa111",
          ahead: 0,
        },
      ],
    });
    renderModule();
    await pick("Repo actions", "origin/feature/x", "Remote branches");
    fireEvent.click(await screen.findByText("Delete on origin…"));
    expect(await screen.findByText(/for everyone/)).toBeTruthy();
    expect(calls.some((call) => (call as [string])[0] === "git_operation")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(calls).toContainEqual([
        "git_operation",
        { repo: "/r/orbit", action: { kind: "delete_remote_branch", name: "origin/feature/x" } },
      ]),
    );
  });

  it("adds a local folder or one over SSH from the sidebar", async () => {
    const calls: unknown[] = [];
    mockGit({}, calls);
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    fireEvent.click(await within(sidebar).findByText("Add a local folder…"));
    await waitFor(() =>
      expect(calls).toContainEqual(["add_git_repo", { path: null, trusted: false }]),
    );
    expect(await screen.findByText("Trust new?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Trust and add" }));
    await waitFor(() =>
      expect(calls).toContainEqual(["add_git_repo", { path: "/r/new", trusted: true }]),
    );
    fireEvent.click(within(sidebar).getByText("Add a remote folder (SSH)…"));
    expect(await screen.findByText("Remote repo over SSH")).toBeTruthy();
  });
  it("removes a repo from Orbit from its sidebar row, once confirmed", async () => {
    const calls: unknown[] = [];
    mockGit({}, calls);
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    const row = (await within(sidebar).findByText("site")).closest("[role=option]") as HTMLElement;
    fireEvent.contextMenu(row);
    fireEvent.click(await screen.findByText("Remove from Orbit…"));
    expect(await screen.findByText("Remove site from Orbit?")).toBeTruthy();
    expect(calls.some((call) => (call as [string])[0] === "remove_git_repo")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(calls).toContainEqual(["remove_git_repo", { path: "/r/site" }]));
  });
  it("opens a repo on its changes with a click; a double click stays there", async () => {
    mockGit();
    setGitPlace({ kind: "history" });
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    const row = () => within(sidebar).getByText("site");
    fireEvent.click(await within(sidebar).findByText("site"));
    await waitFor(() => expect(gitRepo()).toBe("/r/site"));
    expect(gitPlace()).toEqual({ kind: "changes" });
    fireEvent.dblClick(row());
    expect(gitPlace()).toEqual({ kind: "changes" });
    expect(gitRepo()).toBe("/r/site");
    expect(screen.queryByText("Remove from Orbit…")).toBeNull();
  });
  it("lists a forge repo once: as its folder, else as its items with its web page in the menu", async () => {
    const calls: unknown[] = [];
    const inbox = [pull(1, "Orbit/App", "authored"), pull(2, "acme/web", "authored")];
    mockGit({}, calls, { inbox, accounts: [ACCOUNT] });
    setGitPlace({ kind: "inbox", involvement: "review_requested" });
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    await within(sidebar).findByText("acme/web");
    await waitFor(() => expect(sidebar.textContent).not.toContain("Orbit/App"));
    const web = within(sidebar).getByText("acme/web");
    fireEvent.click(web);
    expect(gitPlace()).toEqual({ kind: "inbox", forgeRepo: "acme/web" });
    fireEvent.dblClick(web);
    expect(calls.some((call) => (call as [string])[0] === "open_external")).toBe(false);
    fireEvent.contextMenu(
      within(sidebar).getByText("acme/web").closest("[role=option]") as HTMLElement,
    );
    fireEvent.click(await screen.findByText("Open in browser"));
    await waitFor(() =>
      expect(calls).toContainEqual(["open_external", { url: "https://github.com/acme/web" }]),
    );
  });
  it("creates a branch with the name typed in the prompt", async () => {
    const calls: unknown[] = [];
    mockGit({}, calls);
    setGitPlace({ kind: "history" });
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    fireEvent.click(await within(sidebar).findByRole("option", { name: "Branches" }));
    fireEvent.click(await screen.findByText("feature"));
    fireEvent.keyDown(sidebar, { key: "a" });
    fireEvent.click(await screen.findByText("New branch from feature…"));
    const input = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.input(input, { target: { value: "fix/sync" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    await waitFor(() =>
      expect(calls).toContainEqual([
        "git_branch",
        { repo: "/r/orbit", action: { kind: "create", name: "fix/sync", start: "feature" } },
      ]),
    );
  });
  it("shows a stopped merge with its conflicts, continue and abort", async () => {
    mockGit({
      operation: "merge",
      files: [
        {
          path: "plan.md",
          original: null,
          staged: null,
          unstaged: null,
          untracked: false,
          conflicted: true,
        },
      ],
    });
    renderModule();
    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toContain("Merge in progress");
    expect(banner.textContent).toContain("Conflicted files: 1.");
    expect(screen.getByRole("button", { name: "Continue" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Abort" })).toBeTruthy();
  });

  it("shows the lines each changed file adds and removes, else its status letter", async () => {
    const file = (path: string) => ({
      path,
      original: null,
      staged: null,
      unstaged: "modified",
      untracked: false,
      conflicted: false,
    });
    mockGit({ files: [file("b.ts"), file("logo.png")] });
    renderModule();
    const files = await screen.findByRole("listbox", { name: "Changed files" });
    await waitFor(() => expect(files.textContent).toContain("b.ts+4−1"));
    expect(files.textContent).toContain("logo.pngM");
  });

  it("asks before discarding a file's changes", async () => {
    const calls: unknown[] = [];
    mockGit(
      {
        files: [
          {
            path: "notes.md",
            original: null,
            staged: null,
            unstaged: null,
            untracked: true,
            conflicted: false,
          },
        ],
      },
      calls,
    );
    renderModule();
    const files = await screen.findByRole("listbox", { name: "Changed files" });
    await screen.findByText("notes.md");
    fireEvent.keyDown(files, { key: "d" });
    const discard = await screen.findByRole("button", { name: "Discard" });
    expect(calls.some((call) => (call as [string])[0] === "git_discard")).toBe(false);
    fireEvent.click(discard);
    await waitFor(() =>
      expect(calls).toContainEqual(["git_discard", { repo: "/r/orbit", files: ["notes.md"] }]),
    );
  });

  it("stages a file from its checkbox and a whole section from its header", async () => {
    const calls: unknown[] = [];
    const file = (path: string, staged: string | null) => ({
      path,
      original: null,
      staged,
      unstaged: staged ? null : "modified",
      untracked: false,
      conflicted: false,
    });
    mockGit({ files: [file("a.ts", "modified"), file("b.ts", null), file("c.ts", null)] }, calls);
    renderModule();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Stage b.ts" }));
    await waitFor(() =>
      expect(calls).toContainEqual([
        "git_stage",
        { repo: "/r/orbit", files: ["b.ts"], stage: true },
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Stage all" }));
    await waitFor(() =>
      expect(calls).toContainEqual([
        "git_stage",
        { repo: "/r/orbit", files: ["b.ts", "c.ts"], stage: true },
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Unstage all" }));
    await waitFor(() =>
      expect(calls).toContainEqual([
        "git_stage",
        { repo: "/r/orbit", files: ["a.ts"], stage: false },
      ]),
    );
    expect(screen.getByRole("button", { name: "Commit 1 file" })).toBeTruthy();
  });

  it("lists a repo's items under it, and the inbox by involvement above", async () => {
    mockGit({}, [], {
      inbox: [
        pull(1, "orbit/app", "review_requested"),
        pull(2, "orbit/app", "authored"),
        pull(3, "other/site", "authored"),
      ],
      accounts: [ACCOUNT],
    });
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    await waitFor(() => expect(sidebar.textContent).toContain("History"));

    await pick("Repo actions", "Pull requests & issues");
    const inbox = await screen.findByRole("listbox", { name: "Pull requests & issues" });
    await waitFor(() => expect(inbox.textContent).toContain("PR 2"));
    expect(inbox.textContent).toContain("PR 1");
    expect(inbox.textContent).not.toContain("PR 3");
    expect(sidebar.textContent).toContain("Pull requests & issues2");

    fireEvent.click(within(sidebar).getByText("To review"));
    await waitFor(() => expect(inbox.textContent).not.toContain("PR 2"));
    expect(sidebar.textContent).toContain("To review1");
    expect(sidebar.textContent).toContain("My pull requests2");
    fireEvent.click(within(sidebar).getByText("My pull requests"));
    await waitFor(() => expect(inbox.textContent).toContain("PR 3"));
    expect(inbox.textContent).not.toContain("PR 1");
  });
  it("with one account, lists its repos and the repos where it is mentioned", async () => {
    mockGit({}, [], {
      inbox: [
        pull(1, "orbit/app", "review_requested"),
        pull(2, "orbit/app", "mentioned"),
        pull(3, "other/site", "mentioned"),
        pull(4, "other/site", "mentioned"),
      ],
      accounts: [ACCOUNT],
    });
    setGitPlace({ kind: "inbox", involvement: "review_requested" });
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    await waitFor(() => expect(sidebar.textContent).toContain("Mentioned inother/site2orbit/app1"));
    expect(sidebar.textContent).not.toContain("@thomas");

    fireEvent.click(
      within(sidebar).getAllByRole("option", { name: /other\/site2/ })[0] as HTMLElement,
    );
    const inbox = await screen.findByRole("listbox", { name: "Pull requests & issues" });
    await waitFor(() => expect(inbox.textContent).toContain("PR 3"));
    expect(inbox.textContent).toContain("PR 4");
    expect(inbox.textContent).not.toContain("PR 1");
  });
  it("groups forge repos by account, folds an account, and counts the account picked", async () => {
    const studio = { ...ACCOUNT, id: "a2", login: "studio" };
    mockGit(
      {},
      [],
      {
        inbox: [
          pull(1, "thomas/notes", "review_requested"),
          {
            ...pull(2, "studio/site", "review_requested"),
            account_id: "a2",
            account_login: "studio",
          },
        ],
        accounts: [ACCOUNT, studio],
      },
      refs,
      [
        { path: "/r/orbit", name: "orbit" },
        { path: "ssh://dev@box/srv/dayz", name: "dayz · box" },
      ],
    );
    setGitPlace({ kind: "inbox", involvement: "review_requested" });
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    await waitFor(() => expect(sidebar.textContent).toContain("@studio1 repo"));
    expect(within(sidebar).getByTitle("dev@box:/srv/dayz").textContent).toBe("dayz");
    expect(sidebar.textContent).toContain("To review2");

    fireEvent.click(screen.getByRole("option", { name: /studio\/site/ }));
    const inbox = await screen.findByRole("listbox", { name: "Pull requests & issues" });
    await waitFor(() => expect(inbox.textContent).not.toContain("PR 1"));
    expect(inbox.textContent).toContain("PR 2");

    fireEvent.click(screen.getByRole("option", { name: /@thomas/ }));
    await waitFor(() => expect(sidebar.textContent).not.toContain("thomas/notes"));
    expect(sidebar.textContent).toContain("studio/site");
    fireEvent.click(screen.getByRole("option", { name: /@thomas/ }));
    await waitFor(() => expect(sidebar.textContent).toContain("thomas/notes"));

    setForgeAccount("a2");
    await waitFor(() => expect(sidebar.textContent).toContain("To review1"));
    setForgeAccount(null);
  });
  it("opens a repo over SSH on its overview, and its Git views from there", async () => {
    mockGit({}, [], undefined, refs, [
      { path: "/r/orbit", name: "orbit" },
      { path: "ssh://dev@box/srv/dayz", name: "dayz · box" },
    ]);
    setGitPlace({ kind: "inbox", involvement: "review_requested" });
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    fireEvent.click(await within(sidebar).findByText("dayz"));
    expect(await screen.findByText("Over SSH")).toBeTruthy();
    expect(await screen.findByText("Premier")).toBeTruthy();
    expect(screen.getByText("dev@box /srv/dayz")).toBeTruthy();
    expect(screen.getByText("git@github.com:orbit/app.git")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open in Git" }));
    expect(await screen.findByText("main · dayz")).toBeTruthy();
    expect(within(sidebar).getByText("dayz")).toBeTruthy();
    expect(within(sidebar).getByRole("option", { name: /Changes/, selected: true })).toBeTruthy();
  });
  it("shows each branch's commits ahead and when a repo over SSH was last fetched", async () => {
    mockGit(
      {},
      [],
      undefined,
      {
        ...refs,
        branches: refs.branches.map((entry) =>
          entry.name === "feature" ? { ...entry, upstream: "origin/feature", ahead: 3 } : entry,
        ),
        fetched_at: Math.round(Date.now() / 1000) - 120,
      },
      [{ path: "ssh://dev@box/srv/dayz", name: "dayz · box" }],
    );
    setGitPlace({ kind: "inbox", involvement: "review_requested" });
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    fireEvent.click(await within(sidebar).findByText("dayz"));
    expect(await screen.findByText(/fetched 2 minutes ago/)).toBeTruthy();
    expect(await screen.findByText("↑3")).toBeTruthy();
  });

  it("offers both a forge account and a repo when there is neither", async () => {
    mockIPC((command) =>
      ["forge_accounts", "forge_inbox", "git_repos"].includes(command) ? [] : null,
    );
    renderModule();
    expect(await screen.findByText(/or add a Git repo/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link GitHub or GitLab in Apps" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a repo" })).toBeTruthy();
  });

  it("brings a hidden sidebar back with the focus in it", async () => {
    mockGit();
    setSidebarOpen(false);
    render(() => (
      <>
        <Show when={sidebarOpen()}>
          <GitSidebar />
        </Show>
        <GitView paneIndex={0} focused={false} />
      </>
    ));
    fireEvent.click(await screen.findByRole("button", { name: "Show the sidebar" }));
    const sidebar = await screen.findByRole("listbox", { name: "Forges and repos" });
    await waitFor(() => expect(document.activeElement).toBe(sidebar));
    expect(screen.queryByRole("button", { name: "Show the sidebar" })).toBeNull();
  });
});
