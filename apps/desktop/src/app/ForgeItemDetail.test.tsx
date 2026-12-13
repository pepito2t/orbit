import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ForgeItemView,
  ItemDetailView_Serialize as ItemDetailView,
  JobView_Serialize as JobView,
} from "../bindings";
import { ForgeItemDetail } from "./ForgeItemDetail";
import { safeContent } from "./ForgeMarkdown";

afterEach(() => clearMocks());

const pull: ForgeItemView = {
  block_id: "b12",
  account_id: "a1",
  account_login: "thomas",
  host: "github.com",
  kind: "pull_request",
  title: "Sync the vaults",
  repo: "orbit/app",
  number: 12,
  state: "open",
  url: "https://github.com/orbit/app/pull/12",
  author: "camille",
  author_avatar: null,
  involvement: "review_requested",
  ci: "failure",
  labels: ["sync"],
  updated_at: new Date().toISOString(),
  additions: null,
  deletions: null,
  in_inbox: true,
};

const detail: ItemDetailView = {
  title: "Sync the vaults",
  state: "open",
  url: pull.url,
  author: { login: "camille", avatar: null },
  body: [
    "Fixes the **offline queue**, see [the design](https://example.com/design).",
    "",
    "- [x] tests",
    "",
    '<img src="x" onerror="window.pwned = true"><script>window.pwned = true</script>',
    '<iframe src="https://evil.example"></iframe>',
    "",
    "[bad](javascript:alert(1))",
  ].join("\n"),
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-02T10:00:00Z",
  labels: ["sync"],
  assignees: [{ login: "thomas", avatar: null }],
  reviewers: [{ person: { login: "lea", avatar: null }, state: "approved" }],
  milestone: "2.0",
  source_branch: "feat/sync",
  target_branch: "main",
  commits: 4,
  changed_files: 12,
  timeline: [
    {
      author: { login: "lea", avatar: null },
      body: "One question about the *retry*.",
      created_at: "2026-12-01T12:00:00Z",
      review: null,
      path: null,
      diff_hunk: null,
    },
    {
      author: { login: "sam", avatar: null },
      body: "Why a clone?",
      created_at: "2026-12-01T13:00:00Z",
      review: null,
      path: "src/sync.rs",
      diff_hunk: "@@ -1,2 +1,2 @@\n-let a = b;\n+let a = b.clone();",
    },
  ],
};

const check: JobView = {
  id: 1,
  name: "test",
  stage: null,
  status: "failed",
  started_at: 1_700_000_000,
  finished_at: 1_700_000_180,
  url: "https://github.com/orbit/app/runs/1",
};

function mockForge(item: ForgeItemView, calls: string[] = []) {
  mockIPC((command, args) => {
    calls.push(command);
    if (command === "forge_item") return item;
    if (command === "forge_accounts") return [];
    if (command === "forge_item_detail") return { ...detail, state: item.state };
    if (command === "forge_item_checks") return [check];
    if (command === "forge_merge_options")
      return {
        methods: ["merge"],
        head: "abc",
        delete_branch: null,
        checking: false,
        blocked: null,
        warning: null,
      };
    if (command === "open_external") calls.push(`open ${(args as { url: string }).url}`);
    return null;
  });
}

describe("ForgeItemDetail", () => {
  it("refreshes from the header's right-click menu", async () => {
    const calls: string[] = [];
    mockForge(pull, calls);
    render(() => (
      <ForgeItemDetail id="b12" tab="conversation" onTab={() => {}} onLeave={() => {}} />
    ));
    const title = await screen.findByRole("heading", { name: "Sync the vaults" });
    await screen.findByRole("region", { name: "Description" });
    const before = calls.filter((call) => call === "forge_item_detail").length;
    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseRight]", target: title });
    await user.click(await screen.findByRole("menuitem", { name: "Refresh" }));
    await waitFor(() =>
      expect(calls.filter((call) => call === "forge_item_detail").length).toBe(before + 1),
    );
  });

  it("shows a pull request's description, comments and checks", async () => {
    const calls: string[] = [];
    mockForge(pull, calls);
    const onTab = vi.fn();
    render(() => <ForgeItemDetail id="b12" tab="conversation" onTab={onTab} onLeave={() => {}} />);

    const description = await screen.findByRole("region", { name: "Description" });
    await waitFor(() => expect(description.textContent).toContain("offline queue"));
    expect(description.querySelector("strong")?.textContent).toBe("offline queue");
    const task = description.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(task?.checked).toBe(true);

    const comments = screen.getByRole("region", { name: "Comments" });
    await waitFor(() => expect(comments.textContent).toContain("One question about the"));
    expect(within(comments).getByText("retry").tagName).toBe("EM");

    fireEvent.click(await screen.findByRole("button", { name: /Checks failed: 1/ }));
    expect(onTab).toHaveBeenCalledWith("checks");

    expect(screen.getByText("lea", { selector: "dd *" })).toBeTruthy();
    expect(screen.getByText("Approved")).toBeTruthy();
    expect(screen.getByText(/wants to merge/).textContent).toMatch(
      /wants to merge 4 commits into main from feat\/sync/,
    );

    const hunk = within(comments).getByRole("region", { name: "src/sync.rs" });
    expect(hunk.textContent).toBe("-let a = b;+let a = b.clone();");

    fireEvent.click(screen.getByRole("tab", { name: "Files changed 12" }));
    expect(onTab).toHaveBeenCalledWith("files");
  });

  it("lists the checks on their tab, each opening on the web", async () => {
    const calls: string[] = [];
    mockForge(pull, calls);
    render(() => <ForgeItemDetail id="b12" tab="checks" onTab={() => {}} onLeave={() => {}} />);
    const checks = await screen.findByRole("region", { name: "Checks" });
    await waitFor(() => expect(checks.textContent).toContain("test"));
    expect(within(checks).getByRole("img", { name: "Failed" })).toBeTruthy();
    fireEvent.click(within(checks).getByRole("button"));
    expect(calls).toContain(`open ${check.url}`);
  });

  it("merges from the header of an open pull request", async () => {
    const calls: string[] = [];
    mockForge(pull, calls);
    render(() => (
      <ForgeItemDetail id="b12" tab="conversation" onTab={() => {}} onLeave={() => {}} />
    ));
    fireEvent.click(await screen.findByRole("button", { name: "Merge" }));
    const dialog = await screen.findByRole("dialog", { name: "Merge the pull request" });
    const confirm = within(dialog).getByRole("button", { name: "Merge" });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    await waitFor(() => expect(calls).toContain("forge_merge"));
  });

  it("offers no merge on a merged pull request", async () => {
    mockForge({ ...pull, state: "merged" });
    render(() => (
      <ForgeItemDetail id="b12" tab="conversation" onTab={() => {}} onLeave={() => {}} />
    ));
    await screen.findByRole("region", { name: "Description" });
    expect(screen.queryByRole("button", { name: "Merge" })).toBeNull();
  });

  it("opens links in the system browser and renders no HTML from the body", async () => {
    const calls: string[] = [];
    mockForge(pull, calls);
    render(() => (
      <ForgeItemDetail id="b12" tab="conversation" onTab={() => {}} onLeave={() => {}} />
    ));
    const description = await screen.findByRole("region", { name: "Description" });
    const link = await within(description).findByText("the design");
    fireEvent.click(link);
    expect(calls).toContain("open https://example.com/design");

    expect(description.querySelector("script, iframe")).toBeNull();
    expect(description.querySelector("[onerror]")).toBeNull();
    expect(description.querySelector('img[src="x"]')).toBeNull();
    expect(description.querySelector('a[href^="javascript"]')).toBeNull();
    expect((window as { pwned?: boolean }).pwned).toBeUndefined();
  });

  it("shows an issue without files nor checks", async () => {
    const calls: string[] = [];
    mockForge({ ...pull, kind: "issue", block_id: "b13" }, calls);
    render(() => (
      <ForgeItemDetail id="b13" tab="conversation" onTab={() => {}} onLeave={() => {}} />
    ));
    await screen.findByRole("region", { name: "Comments" });
    expect(screen.queryByRole("tab", { name: "Files" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Checks" })).toBeNull();
    expect(calls).not.toContain("forge_item_checks");
  });

  it("keeps only https images and web links", () => {
    const safe = safeContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "image", attrs: { src: "http://tracker.example/p.gif", alt: "" } },
            { type: "image", attrs: { src: "file:///etc/passwd", alt: "secret" } },
            { type: "image", attrs: { src: "https://example.com/shot.png", alt: "shot" } },
            {
              type: "text",
              text: "go",
              marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }, { type: "bold" }],
            },
          ],
        },
      ],
    });
    expect(safe?.content?.[0]?.content).toEqual([
      { type: "text", text: "secret" },
      { type: "image", attrs: { src: "https://example.com/shot.png", alt: "shot" } },
      { type: "text", text: "go", marks: [{ type: "bold" }] },
    ]);
  });
});
