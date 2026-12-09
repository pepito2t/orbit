import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { setDensity, setTextSize } from "../theme/appearance";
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
  it("a right-click selects the row and hands it to onRowMenu", () => {
    const [selected, setSelected] = createSignal(0);
    const onRowMenu = vi.fn();
    render(() => (
      <List
        items={ITEMS}
        label="Items"
        selectedIndex={selected()}
        onSelect={setSelected}
        onRowMenu={onRowMenu}
        renderRow={(item) => <span>{item}</span>}
      />
    ));
    const notPrevented = fireEvent.contextMenu(screen.getByText("Item 2"));
    expect(selected()).toBe(2);
    expect(onRowMenu).toHaveBeenCalledWith(2);
    expect(notPrevented).toBe(false);
  });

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

  it("supports vim jumps: G to the end, Ctrl-d / Ctrl-u by half pages", () => {
    const { listbox, selected } = renderList();
    fireEvent.keyDown(listbox, { key: "G", shiftKey: true });
    expect(selected()).toBe(ITEMS.length - 1);
    fireEvent.keyDown(listbox, { key: "Home" });
    fireEvent.keyDown(listbox, { key: "d", ctrlKey: true });
    const half = selected();
    expect(half).toBeGreaterThan(1);
    fireEvent.keyDown(listbox, { key: "u", ctrlKey: true });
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

  it("renders section headers without making them selectable", () => {
    const [selected, setSelected] = createSignal(0);
    render(() => (
      <List
        items={["a1", "a2", "b1"]}
        label="Grouped"
        selectedIndex={selected()}
        onSelect={setSelected}
        sectionOf={(item) => `Groupe ${item[0]?.toUpperCase()}`}
        renderRow={(item) => <span>{item}</span>}
      />
    ));
    expect(screen.getByText("Groupe A")).toBeTruthy();
    expect(screen.getByText("Groupe B")).toBeTruthy();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    const listbox = screen.getByRole("listbox");
    fireEvent.keyDown(listbox, { key: "j" });
    fireEvent.keyDown(listbox, { key: "j" });
    expect(selected()).toBe(2);
  });

  it("relabels a section in place when its label changes", () => {
    const [prefix, setPrefix] = createSignal("Group");
    render(() => (
      <List
        items={["a1", "a2"]}
        label="Grouped"
        selectedIndex={0}
        onSelect={() => {}}
        sectionOf={() => `${prefix()} A`}
        renderRow={(item) => <span>{item}</span>}
      />
    ));
    expect(screen.getByText("Group A")).toBeTruthy();
    setPrefix("Groupe");
    expect(screen.getByText("Groupe A")).toBeTruthy();
    expect(screen.queryByText("Group A")).toBeNull();
  });

  it("shows the empty state when there are no items", () => {
    render(() => (
      <List
        items={[]}
        label="Empty"
        selectedIndex={0}
        onSelect={() => {}}
        renderRow={() => null}
        empty={<p>Rien ici</p>}
      />
    ));
    expect(screen.getByText("Rien ici")).toBeTruthy();
  });

  it("opens on Enter, in a new split with Shift+Enter", () => {
    const { listbox, onOpen } = renderList();
    fireEvent.keyDown(listbox, { key: "j" });
    fireEvent.keyDown(listbox, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(1, false);
    fireEvent.keyDown(listbox, { key: "Enter", shiftKey: true });
    expect(onOpen).toHaveBeenLastCalledWith(1, true);
  });

  it("sizes rows from the text size and the density, live", async () => {
    renderList();
    const rowHeight = () => screen.getAllByRole("option")[0]?.style.height;
    expect(rowHeight()).toBe("32px");
    setDensity("spacious");
    await Promise.resolve();
    expect(rowHeight()).toBe("36px");
    setTextSize("16");
    await Promise.resolve();
    // 32 × 16/13 × 1.125
    expect(rowHeight()).toBe("44px");
    setDensity("comfortable");
    setTextSize("13");
    await Promise.resolve();
    expect(rowHeight()).toBe("32px");
  });
});
