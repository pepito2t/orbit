import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { CommitView, RefsView, StatusView } from "../bindings";
import { GitSidebar } from "./GitSidebar";
import { GitView } from "./GitView";
import { setGitPlace, setGitRepo } from "./git";

afterEach(() => {
  clearMocks();
  setGitRepo(null);
  setGitPlace({ kind: "changes" });
});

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
    { name: "main", current: true, remote: false, upstream: null, commit: "aaaa111" },
    { name: "feature", current: false, remote: false, upstream: null, commit: "bbbb222" },
    { name: "origin/main", current: false, remote: true, upstream: null, commit: "aaaa111" },
  ],
  remotes: ["origin"],
  forge_repos: ["orbit/app"],
  tags: [{ name: "v1", commit: "aaaa111", message: "" }],
  stashes: [{ index: 0, message: "On main: wip", at: 0 }],
};

function mockGit(status: Partial<StatusView> = {}, calls: unknown[] = []) {
  mockIPC((command, args) => {
    calls.push([command, args]);
    if (command === "git_repos") {
      return [
        { path: "/r/orbit", name: "orbit" },
        { path: "/r/site", name: "site" },
      ];
    }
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
    if (command === "git_refs") return refs;
    if (command === "git_log") return [commit("aaaa111", "Premier"), commit("bbbb222", "Feature")];
    if (command === "git_operation") return "done";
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

describe("Repos module", () => {
  it("opens repos as tabs and switches with ] and [", async () => {
    mockGit();
    renderModule();
    const orbit = await screen.findByRole("tab", { name: "orbit" });
    await waitFor(() => expect(orbit.getAttribute("aria-selected")).toBe("true"));
    fireEvent.keyDown(screen.getByRole("region", { name: "Repos" }), { key: "]" });
    expect(screen.getByRole("tab", { name: "site" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(screen.getByRole("region", { name: "Repos" }), { key: "[" });
    expect(orbit.getAttribute("aria-selected")).toBe("true");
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
    expect(screen.getByRole("tab", { name: "site" }).getAttribute("aria-selected")).toBe("true");
  });

  it("lists branches, remotes, tags and stashes; a branch jumps to its commit", async () => {
    mockGit();
    renderModule();
    await screen.findByText("Remote origin");
    expect(screen.getByRole("img", { name: "Current branch" })).toBeTruthy();
    expect(screen.getByText("v1")).toBeTruthy();
    fireEvent.click(screen.getByText("feature"));
    const selected = await screen.findByRole("option", { name: /Feature/, selected: true });
    expect(selected).toBeTruthy();

    fireEvent.click(screen.getByText("On main: wip"));
    expect(await screen.findByRole("button", { name: "Apply and delete the stash" })).toBeTruthy();
  });

  it("offers what can be done with a branch, and merges it", async () => {
    const calls: unknown[] = [];
    mockGit({}, calls);
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Branches, tags and stashes" });
    await screen.findByText("feature");
    fireEvent.click(screen.getByText("feature"));
    fireEvent.keyDown(sidebar, { key: "Enter" });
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

  it("creates a branch with the name typed in the prompt", async () => {
    const calls: unknown[] = [];
    mockGit({}, calls);
    renderModule();
    const sidebar = await screen.findByRole("listbox", { name: "Branches, tags and stashes" });
    fireEvent.click(await screen.findByText("feature"));
    fireEvent.keyDown(sidebar, { key: "Enter" });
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
});
