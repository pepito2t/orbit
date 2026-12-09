import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ForgeItemView, MergeOptionsView } from "../bindings";
import { notifyDataChanged } from "./blocks";
import { appCommands } from "./commands";
import { ForgePanel } from "./ForgePanel";
import { setMergeAsked } from "./forge-actions";
import { helpGroups } from "./HelpDialog";
import { navigate } from "./layout";
import { openBlock, toast, undoLast, updateLayout } from "./state";

afterEach(() => {
  vi.useRealTimers();
  clearMocks();
  setMergeAsked(null);
});

const pull: ForgeItemView = {
  block_id: "b12",
  account_id: "a1",
  account_login: "thomas",
  host: "github.com",
  kind: "pull_request",
  title: "Sync des coffres",
  repo: "orbit/app",
  number: 12,
  state: "open",
  url: "https://github.com/orbit/app/pull/12",
  author: "camille",
  involvement: "authored",
  ci: "failure",
  labels: [],
  updated_at: new Date().toISOString(),
  in_inbox: true,
};

const ready: MergeOptionsView = {
  methods: ["merge"],
  head: "h1",
  delete_branch: null,
  checking: false,
  blocked: null,
  warning: null,
};

function mockForge(options: MergeOptionsView, calls: [string, unknown][] = []) {
  mockIPC((command, args) => {
    calls.push([command, args]);
    if (command === "forge_item") return { ...pull };
    if (command === "forge_accounts") return [];
    if (command === "forge_merge_options") return { ...options };
    return null;
  });
  return calls;
}

const called = (calls: [string, unknown][], name: string) =>
  calls.filter(([command]) => command === name);

describe("ForgePanel actions", () => {
  it("disables the merge with the forge's reason", async () => {
    mockForge({
      methods: ["merge"],
      head: "h1",
      delete_branch: null,
      checking: false,
      blocked: "Missing approvals.",
      warning: null,
    });
    render(() => <ForgePanel id="b12" />);
    expect(await screen.findByText("Can't merge: Missing approvals.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Merge/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /Re-run failed CI/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Close/ })).toBeTruthy();
  });

  it("merges only once confirmed, with the chosen method and branch option", async () => {
    const calls = mockForge({
      methods: ["squash", "merge"],
      head: "h1",
      delete_branch: true,
      checking: false,
      blocked: null,
      warning: null,
    });
    render(() => <ForgePanel id="b12" />);
    const open = await screen.findByRole("button", { name: /^Merge/ });
    await waitFor(() => expect(open.hasAttribute("disabled")).toBe(false));
    fireEvent.click(open);

    const squash = await screen.findByRole("radio", { name: "Squash and merge" });
    expect((squash as HTMLInputElement).checked).toBe(true);
    const branch = screen.getByRole("checkbox", { name: "Delete the branch after merging" });
    expect((branch as HTMLInputElement).checked).toBe(true);
    expect(calls.some(([command]) => command === "forge_merge")).toBe(false);

    fireEvent.click(screen.getByRole("radio", { name: "Merge" }));
    fireEvent.click(branch);
    const dialog = screen.getByRole("dialog");
    const confirm = [...dialog.querySelectorAll("button[type=submit]")][0] as HTMLButtonElement;
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(calls).toContainEqual([
        "forge_merge",
        { id: "b12", method: "merge", head: "h1", deleteBranch: false },
      ]),
    );
  });
});

describe("ForgePanel merge readiness", () => {
  it("keeps the merge offered when GitHub may refuse it, with the reason", async () => {
    mockForge({ ...ready, warning: "Branch protection may require reviews or checks first." });
    render(() => <ForgePanel id="b12" />);
    expect(
      await screen.findByText("Branch protection may require reviews or checks first."),
    ).toBeTruthy();
    const open = screen.getByRole("button", { name: /^Merge/ });
    await waitFor(() => expect(open.hasAttribute("disabled")).toBe(false));
  });

  it("asks again while the forge is still checking, a few times at most", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = mockForge({ ...ready, checking: true });
    render(() => <ForgePanel id="b12" />);
    await waitFor(() => expect(called(calls, "forge_merge_options")).toHaveLength(1));
    for (let tick = 0; tick < 8; tick++) await vi.advanceTimersByTimeAsync(2000);
    expect(called(calls, "forge_merge_options")).toHaveLength(6);
  });

  it("reads the merge options once per change", async () => {
    const calls = mockForge(ready);
    render(() => <ForgePanel id="b12" />);
    await waitFor(() => expect(called(calls, "forge_merge_options")).toHaveLength(1));
    notifyDataChanged();
    await waitFor(() => expect(called(calls, "forge_item")).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(called(calls, "forge_merge_options")).toHaveLength(2);
  });
});

describe("forge state changes", () => {
  it("can be undone", async () => {
    const calls = mockForge(ready);
    render(() => <ForgePanel id="b12" />);
    fireEvent.click(await screen.findByRole("button", { name: /^Close/ }));
    await waitFor(() => expect(toast()?.message).toContain("Closed · ⌘Z to undo"));
    await undoLast();
    expect(called(calls, "forge_set_open")).toEqual([
      ["forge_set_open", { id: "b12", open: false }],
      ["forge_set_open", { id: "b12", open: true }],
    ]);

    fireEvent.click(screen.getByRole("button", { name: /^Mark as draft/ }));
    await waitFor(() => expect(toast()?.message).toContain("Marked as draft · ⌘Z to undo"));
    await undoLast();
    expect(called(calls, "forge_set_draft")).toEqual([
      ["forge_set_draft", { id: "b12", draft: true }],
      ["forge_set_draft", { id: "b12", draft: false }],
    ]);
  });
});

describe("forge action keys", () => {
  it("act on the focused pull request page only", async () => {
    mockForge({
      methods: ["merge"],
      head: "h1",
      delete_branch: null,
      checking: false,
      blocked: null,
      warning: null,
    });
    render(() => <ForgePanel id="b12" />);
    await screen.findByRole("button", { name: /^Merge/ });
    const command = (id: string) => appCommands().find((entry) => entry.id === id);
    openBlock("b12", false);
    expect(command("forge.merge")?.when?.()).toBe(true);
    expect(command("forge.rerun")?.when?.()).toBe(true);
    command("forge.merge")?.run();
    expect(await screen.findByRole("dialog", { name: "Merge the pull request" })).toBeTruthy();

    updateLayout((current) => navigate(current, { type: "module", module: "tasks" }));
    expect(command("forge.merge")?.when?.()).toBe(false);
    expect(command("forge.close")?.when?.()).toBe(false);
  });

  it("are in the palette and the help screen, without colliding", () => {
    const all = appCommands();
    const forge = all.filter((command) => command.id.startsWith("forge."));
    expect(forge.map((command) => command.keys?.[0])).toEqual([
      "shift+m",
      "shift+d",
      "shift+b",
      "shift+x",
    ]);
    const keys = all.flatMap((command) => command.keys ?? []);
    expect(new Set(keys).size).toBe(keys.length);
    const group = helpGroups(all).find(([name]) => name === "Pull requests & issues");
    expect(group?.[1].map((entry) => entry.title)).toContain("Merge the pull request");
    const review = helpGroups(all).find(([name]) => name === "Pull request review")?.[1] ?? [];
    for (const key of forge.flatMap((command) => command.keys ?? []))
      expect(review.flatMap((entry) => entry.keys)).not.toContain(key);
  });
});
