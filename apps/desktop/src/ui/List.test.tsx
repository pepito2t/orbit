import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { List } from "./List";

const ITEMS = Array.from({ length: 10_000 }, (_, index) => `Item ${index}`);

function renderList(onOpen = vi.fn()) {
  const [selected, setSelected] = createSignal(0);
  render(() => (
    <List
      items={ITEMS}
      label="Items"
      selectedIndex={selected()}
      onSelect={setSelected}
      onOpen={onOpen}
      renderRow={(item) => <span>{item}</span>}
    />
  ));
  return { listbox: screen.getByRole("listbox", { name: "Items" }), selected, onOpen };
}

describe("List", () => {
  it("renders only a window of a 10k item list", () => {
    renderList();
    const rendered = screen.queryAllByRole("option").length;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(100);
  });

  it("moves the selection with j/k and arrows, clamped to bounds", () => {
    const { listbox, selected } = renderList();
    fireEvent.keyDown(listbox, { key: "k" });
    expect(selected()).toBe(0);
    fireEvent.keyDown(listbox, { key: "j" });
    fireEvent.keyDown(listbox, { key: "ArrowDown" });
    expect(selected()).toBe(2);
    fireEvent.keyDown(listbox, { key: "ArrowUp" });
    expect(selected()).toBe(1);
    fireEvent.keyDown(listbox, { key: "End" });
    expect(selected()).toBe(ITEMS.length - 1);
    fireEvent.keyDown(listbox, { key: "Home" });
    expect(selected()).toBe(0);
  });

  it("ignores modified keys so global shortcuts keep working", () => {
    const { listbox, selected } = renderList();
    fireEvent.keyDown(listbox, { key: "j", metaKey: true });
    expect(selected()).toBe(0);
  });

  it("exposes the selection to assistive tech", () => {
    const { listbox } = renderList();
    fireEvent.keyDown(listbox, { key: "j" });
    const active = listbox.getAttribute("aria-activedescendant");
    expect(active && document.getElementById(active)?.textContent).toBe("Item 1");
  });

  it("opens the selected item on Enter", () => {
    const { listbox, onOpen } = renderList();
    fireEvent.keyDown(listbox, { key: "j" });
    fireEvent.keyDown(listbox, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(1);
  });
});
