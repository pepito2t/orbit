import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { settingAt, writeSetting } from "../settings/settings-file";
import { TrelloSettings } from "./TrelloSettings";

afterEach(() => clearMocks());

describe("Trello settings", () => {
  it("chooses the board, then the list, new cards go to", async () => {
    mockIPC((command, args) => {
      if (command === "trello_status")
        return {
          available: true,
          accounts: [{ id: "a1", name: "Ada", username: "ada", avatar_url: null, revoked: false }],
        };
      if (command === "trello_boards") {
        return [
          { id: "b1", name: "Launch", workspace: null, workspace_id: null, url: "", account: "a1" },
          { id: "b2", name: "Home", workspace: null, workspace_id: null, url: "", account: "a1" },
        ];
      }
      if (command === "trello_board") {
        const board = (args as { board: string }).board;
        return {
          columns: [{ id: `${board}-todo`, name: "To do" }],
          cards: [],
          labels: [],
          members: [],
        };
      }
      return null;
    });
    writeSetting("trello.defaultList", null);
    render(() => <TrelloSettings />);

    const board = await screen.findByRole("combobox", { name: "Board for new cards" });
    await waitFor(() => expect(board.querySelectorAll("option")).toHaveLength(3));
    expect(screen.queryByRole("combobox", { name: "List for new cards" })).toBeNull();
    fireEvent.change(board, { target: { value: "a1/b2" } });

    const list = await screen.findByRole("combobox", { name: "List for new cards" });
    await waitFor(() => expect(list.textContent).toContain("To do"));
    fireEvent.change(list, { target: { value: "b2-todo" } });
    expect(settingAt("trello.defaultList")).toEqual({
      account: "a1",
      board: "b2",
      list: "b2-todo",
    });

    fireEvent.change(board, { target: { value: "a1/b1" } });
    expect(settingAt("trello.defaultList")).toBeNull();
  });

  it("lists the accounts, adds one and removes one", async () => {
    let accounts = [
      { id: "a1", name: "Ada Lovelace", username: "ada", avatar_url: null, revoked: false },
      { id: "b1", name: "", username: "bob", avatar_url: null, revoked: true },
    ];
    const calls: { command: string; args: unknown }[] = [];
    mockIPC((command, args) => {
      calls.push({ command, args });
      if (command === "trello_status") return { available: true, accounts };
      if (command === "trello_boards") {
        return [
          { id: "x1", name: "Launch", workspace: null, workspace_id: null, url: "", account: "a1" },
        ];
      }
      if (command === "trello_sign_in") {
        accounts = [
          ...accounts,
          { id: "c1", name: "Cy", username: "cy", avatar_url: null, revoked: false },
        ];
        return { available: true, accounts };
      }
      if (command === "trello_sign_out") {
        const gone = (args as { account: string }).account;
        accounts = accounts.filter((account) => account.id !== gone);
        return null;
      }
      return null;
    });
    writeSetting("trello.defaultList", null);
    render(() => <TrelloSettings />);

    expect(await screen.findByText("Ada Lovelace")).toBeTruthy();
    expect(screen.getByText("@ada")).toBeTruthy();
    expect(screen.getByText("bob")).toBeTruthy();
    expect(screen.getByText("Trello refused this account: reconnect it.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeTruthy();

    const board = await screen.findByRole("combobox", { name: "Board for new cards" });
    await waitFor(() =>
      expect(board.querySelector("optgroup")?.getAttribute("label")).toBe(
        "Ada Lovelace · Personal boards",
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect(await screen.findByText("Cy")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove Ada Lovelace" }));
    await waitFor(() => expect(screen.queryByText("Ada Lovelace")).toBeNull());
    expect(calls.find((call) => call.command === "trello_sign_out")?.args).toEqual({
      account: "a1",
    });
    expect(screen.getByText("Cy")).toBeTruthy();
  });
});
