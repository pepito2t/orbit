import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { settingAt, writeSetting } from "../settings/settings-file";
import { TrelloSettings } from "./TrelloSettings";

afterEach(() => clearMocks());

describe("Trello settings", () => {
  it("chooses the board, then the list, new cards go to", async () => {
    mockIPC((command, args) => {
      if (command === "trello_status") return { available: true, account: "Ada" };
      if (command === "trello_boards") {
        return [
          { id: "b1", name: "Launch", workspace: null, workspace_id: null, url: "" },
          { id: "b2", name: "Home", workspace: null, workspace_id: null, url: "" },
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
    fireEvent.change(board, { target: { value: "b2" } });

    const list = await screen.findByRole("combobox", { name: "List for new cards" });
    await waitFor(() => expect(list.textContent).toContain("To do"));
    fireEvent.change(list, { target: { value: "b2-todo" } });
    expect(settingAt("trello.defaultList")).toEqual({ board: "b2", list: "b2-todo" });

    fireEvent.change(board, { target: { value: "b1" } });
    expect(settingAt("trello.defaultList")).toBeNull();
  });
});
