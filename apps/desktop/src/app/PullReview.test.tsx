import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { PullReviewView_Serialize } from "../bindings";
import { PullReview } from "./PullReview";
import { draftsOf } from "./review";

afterEach(() => {
  clearMocks();
  localStorage.clear();
});

const review: PullReviewView_Serialize = {
  refs: { base: "b1", start: "b1", head: "h1" },
  files: [
    {
      path: "src/a.ts",
      old_path: null,
      status: "modified",
      additions: 1,
      deletions: 0,
      diff: {
        path: "src/a.ts",
        old_path: null,
        binary: false,
        hunks: [
          {
            range: "-1,2 +1,3",
            section: "",
            signature: "s",
            lines: [
              { kind: "context", text: "one", old_line: 1, new_line: 1 },
              { kind: "added", text: "two", old_line: 2, new_line: 2 },
              { kind: "context", text: "three", old_line: 2, new_line: 3 },
            ],
          },
        ],
      },
    },
    {
      path: "src/b.ts",
      old_path: null,
      status: "added",
      additions: 1,
      deletions: 0,
      diff: {
        path: "src/b.ts",
        old_path: null,
        binary: false,
        hunks: [
          {
            range: "-0,0 +1",
            section: "",
            signature: "t",
            lines: [{ kind: "added", text: "export {};", old_line: 0, new_line: 1 }],
          },
        ],
      },
    },
    {
      path: "assets/logo.png",
      old_path: null,
      status: "added",
      additions: 0,
      deletions: 0,
      diff: null,
    },
  ],
  threads: [
    {
      id: "T1",
      reply_to: "901",
      path: "src/a.ts",
      side: "new",
      line: 2,
      start_line: null,
      resolved: false,
      can_resolve: true,
      comments: [{ author: "camille", body: "Why two?", created_at: "2026-12-07T10:00:00Z" }],
    },
  ],
};

/** Keys go where the focus is, as in the app. */
const press = (key: string, options: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...options });

describe("PullReview", () => {
  it("drafts comments from the keyboard and sends them as one review", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((command, args) => {
      // A fresh copy each time, as real IPC gives.
      if (command === "forge_review") return structuredClone(review);
      if (command === "forge_item") return null;
      if (command === "forge_accounts") return [];
      if (command.startsWith("forge_review_")) calls.push([command, args]);
      if (command === "forge_review_submit") return { sent: 1, summary_sent: true, error: null };
      return null;
    });
    let left = false;
    render(() => <PullReview id="b12" onLeave={() => (left = true)} />);
    const list = await screen.findByRole("listbox", { name: "Files in the pull request" });
    await waitFor(() => expect(document.activeElement).toBe(list));
    expect(screen.getByRole("article", { name: "Review thread" }).textContent).toContain(
      "Why two?",
    );

    press("Enter");
    const diff = screen.getByRole("region", { name: "Diff of src/a.ts" });
    expect(document.activeElement).toBe(diff);
    // A range from the first line to the second, then a comment on it.
    press("v");
    press("j");
    press("c");
    const box = await screen.findByRole("textbox", { name: "Comment on line 1–2" });
    await waitFor(() => expect(document.activeElement).toBe(box));
    fireEvent.input(box, { target: { value: "Name it." } });
    press("Enter", { metaKey: true });
    await waitFor(() => expect(draftsOf("b12")).toHaveLength(1));
    expect(document.activeElement).toBe(diff);
    expect(screen.getByRole("article", { name: "Pending comment" }).textContent).toContain(
      "Name it.",
    );

    // Resolve the thread on the line under the cursor: the diff stays as it was.
    press("R");
    await waitFor(() => expect(screen.getByText("Reopen")).toBeTruthy());
    expect(calls).toContainEqual([
      "forge_review_resolve",
      { id: "b12", thread: "T1", resolved: true },
    ]);
    expect(document.activeElement).toBe(diff);

    // Next file: its diff takes the focus; the one after is binary, the list takes it.
    press("n");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("region", { name: "Diff of src/b.ts" })),
    );
    press("n");
    expect(await screen.findByText(/No diff to show/)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(list));
    press("x");
    expect(screen.getByText("1 viewed", { exact: false })).toBeTruthy();

    press("s");
    const dialog = await screen.findByRole("dialog", { name: "Submit review" });
    fireEvent.click(screen.getByRole("radio", { name: "Approve" }));
    fireEvent.input(screen.getByRole("textbox", { name: "Summary" }), {
      target: { value: "Ship it." },
    });
    fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
    await waitFor(() => expect(draftsOf("b12")).toHaveLength(0));
    expect(calls).toContainEqual([
      "forge_review_submit",
      {
        id: "b12",
        review: {
          verdict: "approve",
          body: "Ship it.",
          refs: review.refs,
          comments: [
            {
              path: "src/a.ts",
              old_path: null,
              start: { kind: "context", old_line: 1, new_line: 1 },
              end: { kind: "added", old_line: 2, new_line: 2 },
              body: "Name it.",
            },
          ],
        },
      },
    ]);

    fireEvent.keyDown(screen.getByRole("listbox", { name: "Files in the pull request" }), {
      key: "Escape",
    });
    expect(left).toBe(true);
  });

  it("comments and replies with the mouse", async () => {
    mockIPC((command) => {
      if (command === "forge_review") return structuredClone(review);
      if (command === "forge_accounts") return [];
      return null;
    });
    render(() => <PullReview id="b14" onLeave={() => {}} />);
    await screen.findByRole("listbox", { name: "Files in the pull request" });

    fireEvent.click(await screen.findByText("one"));
    fireEvent.click(screen.getByText("three"), { shiftKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(await screen.findByRole("textbox", { name: "Comment on line 1–3" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Cancel/ }));

    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(await screen.findByRole("textbox", { name: "Reply" })).toBeTruthy();
  });

  it("keeps the summary for a retry only when it did not go out", async () => {
    mockIPC((command) => {
      if (command === "forge_review") return structuredClone(review);
      if (command === "forge_accounts") return [];
      if (command === "forge_review_submit")
        return { sent: 0, summary_sent: true, error: "The forge refused: no" };
      return null;
    });
    render(() => <PullReview id="b13" onLeave={() => {}} />);
    await screen.findByRole("listbox", { name: "Files in the pull request" });
    press("s");
    const dialog = await screen.findByRole("dialog", { name: "Submit review" });
    const summary = screen.getByRole("textbox", { name: "Summary" }) as HTMLTextAreaElement;
    fireEvent.input(summary, { target: { value: "Looks right." } });
    fireEvent.submit(dialog.querySelector("form") as HTMLFormElement);
    await waitFor(() => expect(summary.value).toBe(""));
    expect(screen.getByRole("dialog", { name: "Submit review" })).toBeTruthy();
  });
});
