import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { KanbanContent_Serialize } from "../bindings";
import { setTaskView, toast } from "./state";
import { TasksView } from "./TasksView";
import { setTaskBoard } from "./trello";

const BOARDS = [
  { id: "b1", name: "Launch", workspace: "Acme", url: "https://trello.com/b/b1" },
  { id: "b2", name: "Home", workspace: null, url: "https://trello.com/b/b2" },
];

const CONTENT: KanbanContent_Serialize = {
  columns: [
    { id: "l1", name: "To do" },
    { id: "l2", name: "Doing" },
  ],
  cards: [
    {
      id: "c1",
      column_id: "l1",
      title: "Write copy",
      pos: 1024,
      url: "https://trello.com/c/c1",
      labels: [{ name: "copy", color: "green" }],
      members: [{ id: "m1", name: "Ada Lovelace", avatar_url: null }],
      due: null,
      due_complete: false,
      checklist: [1, 3],
    },
  ],
};

function mockTrello(moveFails = false) {
  const calls: { command: string; args: unknown }[] = [];
  mockIPC((command, args) => {
    calls.push({ command, args });
    switch (command) {
      case "list_task_summaries":
        return [];
      case "trello_status":
        return { available: true, account: "Ada" };
      case "trello_boards":
        return BOARDS;
      case "trello_board":
        return CONTENT;
      case "trello_move_card":
        if (moveFails) throw { kind: "Invalid", message: "Trello can't be reached." };
        return 512;
      default:
        return null;
    }
  });
  return calls;
}

afterEach(() => {
  clearMocks();
  localStorage.clear();
  setTaskBoard(null);
  setTaskView("list");
});

describe("Trello on the kanban", () => {
  it("picks a board from the selector, grouped by workspace, and shows its lists", async () => {
    mockTrello();
    setTaskView("board");
    render(() => <TasksView paneIndex={0} focused={false} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Board" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("Personal boards")).toBeTruthy();
    expect(within(menu).getByText("Acme")).toBeTruthy();
    await user.click(within(menu).getByRole("menuitem", { name: /Launch/ }));

    const board = await screen.findByRole("listbox", { name: "Trello board" });
    expect(within(board).getByRole("region", { name: "Doing" })).toBeTruthy();
    expect(within(board).getByText("1/3")).toBeTruthy();
    expect(within(board).getByText("copy")).toBeTruthy();
    expect(localStorage.getItem("orbit.tasks.board")).toBe("b1");
    expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
  });

  it("moves a card at once, and puts it back with a message when Trello refuses", async () => {
    const calls = mockTrello(true);
    setTaskBoard("b1");
    setTaskView("board");
    render(() => <TasksView paneIndex={0} focused={false} />);
    const board = await screen.findByRole("listbox", { name: "Trello board" });
    await within(board).findByText("Write copy");

    fireEvent.keyDown(board, { key: "ArrowRight", shiftKey: true });
    expect(
      within(screen.getByRole("region", { name: "Doing" })).getByText("Write copy"),
    ).toBeTruthy();
    await waitFor(() =>
      expect(calls.find((call) => call.command === "trello_move_card")?.args).toMatchObject({
        board: "b1",
        card: "c1",
        column: "l2",
        positions: [],
        index: 0,
      }),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("region", { name: "To do" })).getByText("Write copy"),
      ).toBeTruthy(),
    );
    expect(toast()?.tone).toBe("error");
  });

  it("keeps Orbit's tasks when Trello isn't connected", async () => {
    mockIPC((command) => {
      if (command === "trello_status") return { available: true, account: null };
      if (command === "list_task_summaries") return [];
      return null;
    });
    setTaskBoard("b1");
    setTaskView("board");
    render(() => <TasksView paneIndex={0} focused={false} />);
    expect(await screen.findByRole("listbox", { name: "Task board" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Board" })).toBeNull();
  });
});
