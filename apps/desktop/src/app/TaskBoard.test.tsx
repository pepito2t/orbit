import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CreateDialog } from "./CreateDialog";
import type { BlockSummary } from "./summaries";
import { TaskBoard } from "./TaskBoard";

const task = (id: string, status: BlockSummary["status"]): BlockSummary => ({
  block: {
    id,
    kind: "task",
    title: `Tâche ${id}`,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    archived_at: null,
    done_at: null,
  },
  status,
  priority: null,
  due: null,
  remind_at: null,
  tags: [],
  assignees: [],
  favorite: false,
  in_vault: false,
});

afterEach(() => clearMocks());

/** jsdom has no layout, so no elementFromPoint: answer with a given element. */
function mockPoint(element: Element) {
  const calls: [number, number][] = [];
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (x: number, y: number) => {
      calls.push([x, y]);
      return element;
    },
  });
  return { calls, restore: () => Reflect.deleteProperty(document, "elementFromPoint") };
}

describe("TaskBoard", () => {
  it("moves across columns, skipping empty ones, and opens with Enter", () => {
    const onOpen = vi.fn();
    render(() => (
      <TaskBoard
        tasks={[task("a", "todo"), task("b", "todo"), task("c", "done")]}
        onOpen={onOpen}
      />
    ));
    const board = screen.getByRole("listbox", { name: "Task board" });
    const selected = () => board.querySelector('[aria-selected="true"]')?.textContent ?? "";

    expect(selected()).toContain("Tâche a");
    fireEvent.keyDown(board, { key: "j" });
    expect(selected()).toContain("Tâche b");
    fireEvent.keyDown(board, { key: "l" });
    expect(selected()).toContain("Tâche c");
    fireEvent.keyDown(board, { key: "Enter", shiftKey: true });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ status: "done" }), true);
  });

  it("changes a card's status with Shift+arrow", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "set_task_status") calls.push(args);
      return null;
    });
    render(() => <TaskBoard tasks={[task("a", "todo")]} onOpen={() => {}} />);
    const board = screen.getByRole("listbox", { name: "Task board" });

    fireEvent.keyDown(board, { key: "ArrowRight", shiftKey: true });
    await waitFor(() => expect(calls).toEqual([{ id: "a", status: "in_progress" }]));
  });

  it("moves a card to another column by dragging it with the pointer", async () => {
    const moved: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "set_task_status") moved.push(args);
      return null;
    });
    render(() => <TaskBoard tasks={[task("a", "todo")]} onOpen={vi.fn()} />);
    const card = screen.getByRole("option", { name: /Tâche a/ });
    const done = screen.getByRole("region", { name: "Done" });
    const pointAt = mockPoint(done);
    fireEvent.pointerDown(card, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(card, { clientX: 300, clientY: 40, pointerId: 1 });
    expect(within(done).getByText("Drop a card here")).toBeTruthy();
    fireEvent.pointerUp(card, { pointerId: 1 });
    await waitFor(() => expect(moved).toEqual([{ id: "a", status: "done" }]));
    pointAt.restore();
  });

  it("shows no placeholder for empty fields, and only an urgent priority", () => {
    render(() => (
      <TaskBoard
        tasks={[
          task("a", "todo"),
          { ...task("b", "todo"), priority: "high" },
          { ...task("c", "todo"), priority: "urgent" },
        ]}
        onOpen={vi.fn()}
      />
    ));
    expect(screen.queryByLabelText("No priority")).toBeNull();
    expect(screen.queryByLabelText("High")).toBeNull();
    expect(screen.getByLabelText("Urgent")).toBeTruthy();
  });

  it("creates a task straight in the column whose + was clicked", async () => {
    const calls: { command: string; args: unknown }[] = [];
    mockIPC((command, args) => {
      calls.push({ command, args });
      if (command === "create_block") return { ...task("new", "todo").block, title: "Ship" };
      return null;
    });
    render(() => (
      <>
        <TaskBoard tasks={[]} onOpen={vi.fn()} />
        <CreateDialog />
      </>
    ));
    fireEvent.click(screen.getByRole("button", { name: "New task in Done" }));
    fireEvent.input(await screen.findByLabelText("Title"), { target: { value: "Ship" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(calls.find((call) => call.command === "set_task_status")?.args).toMatchObject({
        id: "new",
        status: "done",
      }),
    );
  });
});
