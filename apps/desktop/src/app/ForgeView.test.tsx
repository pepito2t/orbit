import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { ForgeItemView } from "../bindings";
import { expectResizable } from "../ui/expect-resizable";
import { ForgeView } from "./ForgeView";

afterEach(() => clearMocks());

const item: ForgeItemView = {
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
  involvement: "review_requested",
  ci: "failure",
  labels: [],
  updated_at: new Date().toISOString(),
  in_inbox: true,
};

describe("ForgeView", () => {
  it("shows reviews first, opens in the browser with o and makes a task with t", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "forge_accounts") {
        return [
          {
            id: "a1",
            kind: "github",
            host: "github.com",
            login: "thomas",
            name: null,
            avatar: null,
            last_sync_at: null,
            last_error: null,
            reconnect: false,
          },
        ];
      }
      if (command === "forge_inbox") return [item];
      if (command === "open_external") calls.push(["open", (args as { url: string }).url]);
      if (command === "forge_item_to_task") {
        calls.push("task");
        return {
          id: "t1",
          kind: "task",
          title: "x",
          created_at: "",
          updated_at: "",
          archived_at: null,
          done_at: null,
        };
      }
      return null;
    });
    render(() => <ForgeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Pull requests & issues" });
    await waitFor(() => expect(list.textContent).toContain("To review"));
    expect(list.textContent).toContain("orbit/app#12");
    expect(screen.getAllByRole("img", { name: "CI failed" }).length).toBeGreaterThan(0);

    fireEvent.keyDown(list, { key: "o" });
    await waitFor(() => expect(calls).toContainEqual(["open", item.url]));
    fireEvent.keyDown(list, { key: "t" });
    await waitFor(() => expect(calls).toContain("task"));
  });

  it("opens no pane until Enter, and Esc closes it back to the list", async () => {
    mockIPC((command) => {
      if (command === "forge_accounts") return [];
      if (command === "forge_inbox") return [item];
      return null;
    });
    render(() => <ForgeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Pull requests & issues" });
    await waitFor(() => expect(list.textContent).toContain("To review"));
    expect(screen.queryByRole("complementary", { name: "Preview" })).toBeNull();

    fireEvent.keyDown(list, { key: "Enter" });
    const pane = await screen.findByRole("complementary", { name: "Preview" });
    expect(pane.textContent).toContain("Sync des coffres");
    expectResizable(pane);

    fireEvent.keyDown(list, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Preview" })).toBeNull();
    expect(document.activeElement).toBe(list);

    fireEvent.keyDown(list, { key: "Enter" });
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    expect(screen.queryByRole("complementary", { name: "Preview" })).toBeNull();
  });

  it("invites to connect an account when there is none", async () => {
    mockIPC((command) => (command === "forge_accounts" || command === "forge_inbox" ? [] : null));
    render(() => <ForgeView paneIndex={0} focused={false} />);
    expect(await screen.findByText(/Connect GitHub or GitLab/)).toBeTruthy();
  });
});
