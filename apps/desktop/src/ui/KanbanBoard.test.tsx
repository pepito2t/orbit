import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { type BoardColumn, KanbanBoard } from "./KanbanBoard";

interface Item {
  id: string;
  title: string;
}

const columns: BoardColumn<Item>[] = [
  {
    id: "a",
    label: "Ideas",
    items: [
      { id: "1", title: "One" },
      { id: "2", title: "Two" },
    ],
  },
  { id: "b", label: "Doing", items: [{ id: "3", title: "Three" }] },
  { id: "c", label: "Shipped", items: [] },
];

function renderBoard(ordered: boolean, onMove = vi.fn()) {
  render(() => (
    <KanbanBoard
      label="Board"
      ordered={ordered}
      columns={columns}
      itemId={(item) => item.id}
      itemTitle={(item) => item.title}
      renderCard={(item) => <span>{item.title}</span>}
      onMove={onMove}
    />
  ));
  return onMove;
}

/** jsdom has no layout: the pointer is over `column`, and each card is 40 px tall, stacked. */
function layout(column: Element) {
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => column,
  });
  for (const [index, card] of [...column.querySelectorAll("[data-board-card]")].entries()) {
    card.getBoundingClientRect = () => ({ top: index * 40, height: 40 }) as DOMRect;
  }
  return () => Reflect.deleteProperty(document, "elementFromPoint");
}

function drag(card: Element, y: number) {
  fireEvent.pointerDown(card, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
  fireEvent.pointerMove(card, { clientX: 20, clientY: y, pointerId: 1 });
  fireEvent.pointerUp(card, { pointerId: 1 });
}

describe("KanbanBoard", () => {
  it("draws any columns, with their counts", () => {
    renderBoard(false);
    expect(screen.getByRole("region", { name: "Ideas" }).textContent).toContain("2");
    expect(screen.getByRole("region", { name: "Shipped" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Three, Doing" })).toBeTruthy();
  });

  it("reorders inside a column when ordered, with the index among the other cards", () => {
    const onMove = renderBoard(true);
    const restore = layout(screen.getByRole("region", { name: "Ideas" }));
    drag(screen.getByRole("option", { name: "One, Ideas" }), 70);
    expect(onMove).toHaveBeenCalledWith({ id: "1", title: "One" }, "a", 1);
    restore();
  });

  it("drops at a place in another column", () => {
    const onMove = renderBoard(true);
    const restore = layout(screen.getByRole("region", { name: "Doing" }));
    drag(screen.getByRole("option", { name: "Two, Ideas" }), 5);
    expect(onMove).toHaveBeenCalledWith({ id: "2", title: "Two" }, "b", 0);
    restore();
  });

  it("ignores a drop in the card's own column when unordered", () => {
    const onMove = renderBoard(false);
    const restore = layout(screen.getByRole("region", { name: "Ideas" }));
    drag(screen.getByRole("option", { name: "One, Ideas" }), 70);
    expect(onMove).not.toHaveBeenCalled();
    restore();
  });

  it("moves to the end of the next column with Shift+arrow", () => {
    const onMove = renderBoard(true);
    fireEvent.keyDown(screen.getByRole("listbox", { name: "Board" }), {
      key: "ArrowRight",
      shiftKey: true,
    });
    expect(onMove).toHaveBeenCalledWith({ id: "1", title: "One" }, "b", 1);
  });
});
