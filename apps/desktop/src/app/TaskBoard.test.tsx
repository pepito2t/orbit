import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  tags: [],
  in_vault: false,
});

afterEach(() => clearMocks());

describe("TaskBoard", () => {
  it("moves across columns, skipping empty ones, and opens with Enter", () => {
    const onOpen = vi.fn();
    render(() => (
      <TaskBoard
        tasks={[task("a", "todo"), task("b", "todo"), task("c", "done")]}
        onOpen={onOpen}
      />
    ));
    const board = screen.getByRole("listbox", { name: "Kanban des tâches" });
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
    const board = screen.getByRole("listbox", { name: "Kanban des tâches" });

    fireEvent.keyDown(board, { key: "ArrowRight", shiftKey: true });
    await waitFor(() => expect(calls).toEqual([{ id: "a", status: "in_progress" }]));
  });
});
