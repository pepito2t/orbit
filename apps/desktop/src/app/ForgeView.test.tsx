import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { ForgeItemView } from "../bindings";
import { writeSetting } from "../settings/settings-file";
import { expectResizable } from "../ui/expect-resizable";
import { ForgeView } from "./ForgeView";
import { type GitPlace, gitPlace, setGitPlace } from "./git";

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
  additions: null,
  deletions: null,
  in_inbox: true,
};

describe("ForgeView", () => {
  it("shows reviews first, opens in the browser with o and makes a Trello card with t", async () => {
    const calls: unknown[] = [];
    writeSetting("trello.defaultList", { account: "a1", board: "b1", list: "l1" });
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
            from_cli: false,
          },
        ];
      }
      if (command === "forge_inbox") return [item];
      if (command === "open_external") calls.push(["open", (args as { url: string }).url]);
      if (command === "trello_board") return { columns: [{ id: "l1", name: "Inbox" }], cards: [] };
      if (command === "trello_create_card") {
        calls.push(["card", args]);
        return { id: "c1" };
      }
      return null;
    });
    render(() => <ForgeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Pull requests & issues" });
    await waitFor(() => expect(list.textContent).toContain("To review"));
    expect(list.textContent).toContain("#12orbit/app");
    expect(screen.getAllByRole("img", { name: "CI failed" }).length).toBeGreaterThan(0);

    fireEvent.keyDown(list, { key: "o" });
    await waitFor(() => expect(calls).toContainEqual(["open", item.url]));
    fireEvent.keyDown(list, { key: "t" });
    await waitFor(() =>
      expect(calls).toContainEqual([
        "card",
        { account: "a1", board: "b1", column: "l1", title: item.title, description: item.url },
      ]),
    );
  });

  it("shows the author's picture on the row", async () => {
    const url = "https://avatars.githubusercontent.com/u/1?v=4";
    mockIPC((command) => {
      if (command === "forge_accounts") return [];
      if (command === "forge_inbox") return [{ ...item, author_avatar: url }];
      return null;
    });
    render(() => <ForgeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Pull requests & issues" });
    await waitFor(() => expect(list.querySelector(`img[src="${url}"]`)).not.toBeNull());
  });

  it("right-click offers the row's actions; keys in the menu stay in the menu", async () => {
    const opened: string[] = [];
    mockIPC((command, args) => {
      if (command === "forge_accounts") return [];
      if (command === "forge_inbox") return [item];
      if (command === "open_external") opened.push((args as { url: string }).url);
      return null;
    });
    render(() => <ForgeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Pull requests & issues" });
    await waitFor(() => expect(list.textContent).toContain("Sync des coffres"));
    const user = userEvent.setup();
    await user.pointer({
      keys: "[MouseRight]",
      target: within(list).getByText("Sync des coffres"),
    });
    await user.click(await screen.findByRole("menuitem", { name: /Preview/ }));
    expectResizable(await screen.findByRole("complementary", { name: "Preview" }));

    await user.pointer({
      keys: "[MouseRight]",
      target: within(list).getByText("Sync des coffres"),
    });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: /Review/ })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(menu.isConnected).toBe(false));
    // Esc closed the menu only, not the preview behind it.
    expect(screen.getByRole("complementary", { name: "Preview", hidden: true })).toBeTruthy();

    await user.pointer({
      keys: "[MouseRight]",
      target: within(list).getByText("Sync des coffres"),
    });
    await user.click(await screen.findByRole("menuitem", { name: /Open in browser/ }));
    await waitFor(() => expect(opened).toEqual([item.url]));
  });

  it("opens the item in Forges on click and Enter, its files with r", async () => {
    mockIPC((command) => {
      if (command === "forge_accounts") return [];
      if (command === "forge_inbox") return [item];
      return null;
    });
    setGitPlace({ kind: "inbox", involvement: "review_requested" });
    render(() => <ForgeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Pull requests & issues" });
    await waitFor(() => expect(list.textContent).toContain("To review"));
    const from = { kind: "inbox", involvement: "review_requested" };

    fireEvent.keyDown(list, { key: "Enter" });
    expect(gitPlace()).toEqual({ kind: "review", id: "b12", tab: "conversation", from });
    expect(screen.queryByRole("complementary", { name: "Preview" })).toBeNull();

    setGitPlace(from as GitPlace);
    fireEvent.click(within(list).getByText("Sync des coffres"));
    expect(gitPlace()).toEqual({ kind: "review", id: "b12", tab: "conversation", from });

    setGitPlace(from as GitPlace);
    fireEvent.keyDown(list, { key: "r" });
    expect(gitPlace()).toEqual({ kind: "review", id: "b12", tab: "files", from });
  });

  it("shows each item's state and number, and its labels in one repo's list", async () => {
    const account = {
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
    mockIPC((command) => {
      if (command === "forge_accounts") return [account];
      if (command === "forge_inbox")
        return [
          { ...item, labels: ["bug", "sync"] },
          { ...item, block_id: "b13", number: 13, state: "merged", title: "Fusion" },
          { ...item, block_id: "b14", number: 14, kind: "issue", state: "closed", title: "Vieux" },
        ];
      return null;
    });
    const { unmount } = render(() => <ForgeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(list.textContent).toContain("Vieux"));
    expect(within(list).getAllByRole("img", { name: "Still open" })).toHaveLength(1);
    expect(within(list).getByRole("img", { name: "Merged" })).toBeTruthy();
    expect(within(list).getByRole("img", { name: "Closed" })).toBeTruthy();
    expect(list.textContent).toContain("#12orbit/app");
    unmount();

    render(() => <ForgeView paneIndex={0} focused={false} filter={{ forgeRepo: "orbit/app" }} />);
    const repoList = await screen.findByRole("listbox");
    await waitFor(() => expect(repoList.textContent).toContain("bug · sync"));
    expect(screen.getByRole("heading", { name: "orbit/app" })).toBeTruthy();
  });

  it("lists every open item of a repo, by kind, and opens one nobody opened yet", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      if (command === "forge_accounts") return [];
      if (command === "forge_repo_items")
        return [
          { ...item, in_inbox: false },
          { ...item, block_id: "b3", number: 3, kind: "issue", title: "Bug", in_inbox: false },
        ];
      if (command === "keep_forge_item") return "b3";
      return null;
    });
    const from = { kind: "inbox", repo: "/r/orbit" } as const;
    setGitPlace(from);
    render(() => <ForgeView paneIndex={0} focused={false} filter={from} />);
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(list.textContent).toContain("Bug"));
    expect(calls).not.toContainEqual(["forge_inbox", expect.anything()]);

    fireEvent.click(screen.getByRole("button", { name: /^Pull requests/ }));
    expect(list.textContent).not.toContain("Bug");
    fireEvent.click(screen.getByRole("button", { name: /^Issues/ }));
    expect(list.textContent).not.toContain("Sync des coffres");

    fireEvent.click(within(list).getByText("Bug"));
    await waitFor(() =>
      expect(gitPlace()).toEqual({ kind: "review", id: "b3", tab: "conversation", from }),
    );
    expect(calls).toContainEqual([
      "keep_forge_item",
      { repo: "/r/orbit", kind: "issue", number: 3 },
    ]);
    fireEvent.click(screen.getByRole("button", { name: /^All/ }));
  });

  it("beside a review, opens the item the cursor moves to", async () => {
    mockIPC((command) => {
      if (command === "forge_accounts") return [];
      if (command === "forge_inbox")
        return [item, { ...item, block_id: "b13", number: 13, title: "Fusion" }];
      return null;
    });
    const from = { kind: "inbox" } as const;
    setGitPlace({ kind: "review", id: "b12", tab: "files", from });
    render(() => <ForgeView paneIndex={0} focused={false} filter={{}} current="b12" />);
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(list.textContent).toContain("Fusion"));

    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(gitPlace()).toEqual({ kind: "review", id: "b13", tab: "conversation", from });
  });

  it("with every account shown, lists each one's first items and a row for the rest", async () => {
    const account = (id: string, login: string) => ({
      id,
      kind: "github",
      host: "github.com",
      login,
      name: null,
      avatar: null,
      last_sync_at: null,
      last_error: null,
      reconnect: false,
      from_cli: false,
    });
    const items = [1, 2, 3, 4, 5].map((n) => ({ ...item, block_id: `a${n}`, title: `Mine ${n}` }));
    items.push({
      ...item,
      block_id: "b1",
      account_id: "a2",
      account_login: "lumen",
      title: "Theirs",
    });
    mockIPC((command) => {
      if (command === "forge_accounts") return [account("a1", "thomas"), account("a2", "lumen")];
      if (command === "forge_inbox") return items;
      return null;
    });
    render(() => <ForgeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(list.textContent).toContain("Theirs"));
    expect(list.textContent).toContain("Mine 3");
    expect(list.textContent).not.toContain("Mine 4");
    fireEvent.click(screen.getByRole("button", { name: "2 more from 1 account" }));
    await waitFor(() => expect(list.textContent).toContain("Mine 5"));
    expect(screen.queryByRole("button", { name: /more from/ })).toBeNull();
  });

  it("invites to connect an account when there is none", async () => {
    mockIPC((command) => (command === "forge_accounts" || command === "forge_inbox" ? [] : null));
    render(() => <ForgeView paneIndex={0} focused={false} />);
    expect(await screen.findByText(/Connect GitHub or GitLab/)).toBeTruthy();
  });
});
