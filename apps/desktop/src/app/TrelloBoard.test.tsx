import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { KanbanCardDetail_Serialize, KanbanContent_Serialize } from "../bindings";
import { openedApp, setSettingsOpen, settingsOpen, toast } from "./state";
import { TasksView } from "./TasksView";
import { openTrelloCard, setTaskBoard } from "./trello";

const BOARDS = [
  {
    id: "b1",
    name: "Launch",
    workspace: "Acme",
    workspace_id: "o1",
    url: "https://trello.com/b/b1",
    account: "a1",
  },
  {
    id: "b2",
    name: "Home",
    workspace: null,
    workspace_id: null,
    url: "https://trello.com/b/b2",
    account: "a1",
  },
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
      labels: [{ id: "x", name: "copy", color: "green" }],
      members: [{ id: "m1", name: "Ada Lovelace", avatar_url: null }],
      due: null,
      due_complete: false,
      checklist: [1, 3],
    },
  ],
  labels: [
    { id: "x", name: "copy", color: "green" },
    { id: "y", name: "later", color: null },
  ],
  members: [{ id: "m1", name: "Ada Lovelace", avatar_url: null }],
};

const DETAIL: KanbanCardDetail_Serialize = {
  card: CONTENT.cards[0] as KanbanContent_Serialize["cards"][number],
  description: "Draft the **launch** post.",
  checklists: [
    {
      id: "k1",
      name: "Steps",
      items: [
        { id: "i1", name: "Outline", checked: true },
        { id: "i2", name: "Draft", checked: false },
        { id: "i3", name: "Proofread", checked: false },
      ],
    },
  ],
  comments: [
    {
      id: "a1",
      author: { id: "m1", name: "Ada Lovelace", avatar_url: null },
      text: "First pass done",
      date: "2026-12-11T10:00:00.000Z",
    },
  ],
  attachments: [],
};

function mockTrello(moveFails = false, updateFails = false) {
  const calls: { command: string; args: unknown }[] = [];
  mockIPC((command, args) => {
    calls.push({ command, args });
    switch (command) {
      case "trello_status":
        return {
          available: true,
          accounts: [{ id: "a1", name: "Ada", username: "ada", avatar_url: null, revoked: false }],
        };
      case "trello_boards":
        return BOARDS;
      case "trello_board":
        return CONTENT;
      case "trello_card":
        return DETAIL;
      case "trello_add_comment":
        return {
          id: "a2",
          author: { id: "m1", name: "Ada Lovelace", avatar_url: null },
          text: (args as { text: string }).text,
          date: "2026-12-13T10:00:00.000Z",
        };
      case "trello_create_card":
        return {
          ...CONTENT.cards[0],
          id: `new-${(args as { title: string }).title}`,
          title: (args as { title: string }).title,
        };
      case "trello_create_list":
        return { id: "l3", name: (args as { name: string }).name };
      case "trello_create_board":
        return {
          id: "b3",
          name: (args as { name: string }).name,
          workspace: null,
          workspace_id: null,
          url: "https://trello.com/b/b3",
          account: "a1",
        };
      case "trello_update_card":
        if (updateFails) throw { kind: "Invalid", message: "Trello can't be reached." };
        return null;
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
  setTaskBoard("a1", "b1");
  setSettingsOpen(false);
});

describe("Trello on the kanban", () => {
  it("picks a board from the selector, grouped by workspace, and shows its lists", async () => {
    mockTrello();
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
    expect(localStorage.getItem("orbit.tasks.board")).toBe("a1/b1");
    expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
  });

  it("moves a card at once, and reads the board again with a message when Trello refuses", async () => {
    const calls = mockTrello(true);
    setTaskBoard("a1", "b1");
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
    expect(calls.filter((call) => call.command === "trello_board")).toHaveLength(2);
  });

  it("shows only Trello: without a connection, a way to connect it", async () => {
    const calls: string[] = [];
    mockIPC((command) => {
      calls.push(command);
      if (command === "trello_status") return { available: true, accounts: [] };
      return null;
    });
    render(() => <TasksView paneIndex={0} focused={false} />);
    await screen.findByText("Your tasks live in Trello.");
    expect(screen.queryByRole("button", { name: "Board" })).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Connect Trello" }));
    expect(settingsOpen()).toBe(true);
    expect(openedApp()).toBe("trello");
    expect(calls).not.toContain("list_task_summaries");
  });

  it("shows the first board when the remembered one is gone", async () => {
    const calls = mockTrello();
    setTaskBoard("a1", "gone");
    render(() => <TasksView paneIndex={0} focused={false} />);
    await screen.findByRole("listbox", { name: "Trello board" });
    expect(calls.find((call) => call.command === "trello_board")?.args).toMatchObject({
      board: "b1",
    });
  });

  it("opens a card asked for from elsewhere, once its board shows", async () => {
    mockTrello();
    openTrelloCard("a1", "b1", "c1");
    render(() => <TasksView paneIndex={0} focused={false} />);
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("textbox", { name: "Card title" })).toBeTruthy();
  });
});

async function openBoard() {
  setTaskBoard("a1", "b1");
  render(() => <TasksView paneIndex={0} focused={false} />);
  const board = await screen.findByRole("listbox", { name: "Trello board" });
  await within(board).findByText("Write copy");
  return board;
}

async function openCard() {
  const board = await openBoard();
  fireEvent.click(within(board).getByRole("option", { name: /Write copy/ }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByRole("textbox", { name: "Card title" });
  return dialog;
}

describe("a Trello card's dialog", () => {
  it("opens on a click with the card's details, and saves a new title", async () => {
    const calls = mockTrello();
    const dialog = await openCard();
    expect(within(dialog).getByText("First pass done")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "copy", pressed: true })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "later", pressed: false })).toBeTruthy();

    const title = within(dialog).getByRole("textbox", { name: "Card title" }) as HTMLInputElement;
    const user = userEvent.setup();
    await user.tripleClick(title);
    await user.keyboard("Write launch copy{Enter}");
    await waitFor(() =>
      expect(calls.find((call) => call.command === "trello_update_card")?.args).toMatchObject({
        board: "b1",
        card: "c1",
        changes: { title: "Write launch copy" },
      }),
    );
    expect(
      within(screen.getByRole("listbox", { name: "Trello board", hidden: true })).getByText(
        "Write launch copy",
      ),
    ).toBeTruthy();
  });

  it("checks a checklist item at once and counts it on the card", async () => {
    const calls = mockTrello();
    const dialog = await openCard();
    const steps = within(dialog).getByRole("region", { name: "Steps" });
    fireEvent.click(within(steps).getByRole("checkbox", { name: "Draft" }));
    await waitFor(() =>
      expect(calls.find((call) => call.command === "trello_update_check_item")?.args).toMatchObject(
        { card: "c1", item: "i2", name: null, checked: true },
      ),
    );
    expect(
      within(within(dialog).getByRole("region", { name: "Steps" })).getByText("2/3"),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("listbox", { name: "Trello board", hidden: true })).getByText("2/3"),
    ).toBeTruthy();
  });

  it("reads the card again when Trello refuses a change", async () => {
    const calls = mockTrello(false, true);
    const dialog = await openCard();
    const title = within(dialog).getByRole("textbox", { name: "Card title" });
    const user = userEvent.setup();
    await user.tripleClick(title);
    await user.keyboard("Renamed{Enter}");
    await waitFor(() =>
      expect(calls.filter((call) => call.command === "trello_card")).toHaveLength(2),
    );
    await waitFor(() =>
      expect(
        (within(dialog).getByRole("textbox", { name: "Card title" }) as HTMLInputElement).value,
      ).toBe("Write copy"),
    );
    expect(toast()?.tone).toBe("error");
  });

  it("keeps a refused description open with its text, and Escape does not drop it", async () => {
    const calls = mockTrello(false, true);
    const dialog = await openCard();
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("button", { name: "Edit" }));
    const text = within(dialog).getByRole("textbox", { name: "Description" });
    await user.type(text, " More.");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.filter((call) => call.command === "trello_card")).toHaveLength(2),
    );
    expect(
      (within(dialog).getByRole("textbox", { name: "Description" }) as HTMLTextAreaElement).value,
    ).toBe("Draft the **launch** post. More.");
  });

  it("adds a comment on top of the others", async () => {
    const calls = mockTrello();
    const dialog = await openCard();
    const user = userEvent.setup();
    await user.type(within(dialog).getByRole("textbox", { name: "Write a comment" }), "Shipped");
    await user.click(within(dialog).getByRole("button", { name: "Comment" }));
    expect(await within(dialog).findByText("Shipped")).toBeTruthy();
    expect(calls.find((call) => call.command === "trello_add_comment")?.args).toMatchObject({
      card: "c1",
      text: "Shipped",
    });
    expect(
      (within(dialog).getByRole("textbox", { name: "Write a comment" }) as HTMLTextAreaElement)
        .value,
    ).toBe("");
  });
});

describe("Trello lists and boards", () => {
  it("adds several cards in a row, then gives the keys back to the board", async () => {
    const calls = mockTrello();
    const board = await openBoard();
    const user = userEvent.setup();
    await user.click(within(board).getAllByRole("button", { name: /^New card in/ })[0] as Element);
    const input = await within(board).findByRole("textbox", { name: "Card title" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    await user.keyboard("First{Enter}");
    await within(board).findByText("First");
    await user.keyboard("Second{Enter}");
    await within(board).findByText("Second");
    await user.keyboard("{Escape}");
    expect(within(board).queryByRole("textbox", { name: "Card title" })).toBeNull();
    expect(
      calls
        .filter((call) => call.command === "trello_create_card")
        .map((call) => (call.args as { title: string }).title),
    ).toEqual(["First", "Second"]);
  });

  it("adds a list after the last one", async () => {
    const calls = mockTrello();
    const board = await openBoard();
    const user = userEvent.setup();
    await user.click(within(board).getByRole("button", { name: "Add a list" }));
    await user.type(
      await within(board).findByRole("textbox", { name: "List name" }),
      "Done{Enter}",
    );
    expect(await within(board).findByRole("region", { name: "Done" })).toBeTruthy();
    expect(calls.find((call) => call.command === "trello_create_list")?.args).toMatchObject({
      board: "b1",
      name: "Done",
    });
  });

  it("creates a board in a workspace and opens it", async () => {
    const calls = mockTrello();
    await openBoard();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Board" }));
    await user.click(await screen.findByRole("menuitem", { name: /New board/ }));
    const dialog = await screen.findByRole("dialog");
    expect(
      (within(dialog).getByRole("combobox", { name: "Workspace" }) as HTMLSelectElement).value,
    ).toBe("o1");
    await user.type(within(dialog).getByRole("textbox", { name: "New board" }), "Roadmap{Enter}");
    await waitFor(() =>
      expect(calls.find((call) => call.command === "trello_create_board")?.args).toMatchObject({
        account: "a1",
        name: "Roadmap",
        workspace: "o1",
      }),
    );
    await waitFor(() => expect(localStorage.getItem("orbit.tasks.board")).toBe("a1/b3"));
  });
});
