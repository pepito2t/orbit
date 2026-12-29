import { describe, expect, it } from "vitest";
import {
  back,
  closeFocused,
  closeTab,
  currentRoute,
  dropCurrentRoute,
  focusDirection,
  focusPane,
  forward,
  initialLayout,
  type Layout,
  navigate,
  openInNewPane,
  type Pane,
  parseLayout,
  type Route,
  showBeside,
  splitFocused,
  toggleMaximize,
  withTab,
} from "./layout";

const docs: Route = { type: "module", module: "docs" };
const tasks: Route = { type: "module", module: "tasks" };
const block = (id: string): Route => ({ type: "block", id });

const routeOf = (layout: Layout, pane = layout.focused) => {
  const target = layout.panes[pane];
  if (!target) throw new Error(`no pane ${pane}`);
  return currentRoute(target);
};

describe("layout history", () => {
  it("navigates, goes back and forward", () => {
    let layout = navigate(navigate(initialLayout(), docs), block("a"));
    expect(routeOf(layout)).toEqual(block("a"));

    layout = back(layout);
    expect(routeOf(layout)).toEqual(docs);
    layout = forward(layout);
    expect(routeOf(layout)).toEqual(block("a"));
  });

  it("drops the forward history when navigating after going back", () => {
    let layout = navigate(navigate(initialLayout(), docs), tasks);
    layout = navigate(back(layout), block("a"));
    expect(forward(layout)).toEqual(layout);
    expect(layout.panes[0]?.history).toEqual([
      { type: "module", module: "home" },
      docs,
      block("a"),
    ]);
  });

  it("does not stack the same route twice", () => {
    const layout = navigate(navigate(initialLayout(), docs), docs);
    expect(layout.panes[0]?.history).toHaveLength(2);
  });

  it("drops a route from a pane's history: back where it was, else Home or the pane closes", () => {
    const layout = navigate(navigate(initialLayout(), docs), block("chat"));
    const dropped = dropCurrentRoute(layout, 0);
    expect(routeOf(dropped)).toEqual(docs);
    expect(forward(dropped)).toEqual(dropped);

    const alone = parseLayout({ panes: [{ id: "p1", history: [block("chat")], index: 0 }] });
    expect(dropCurrentRoute(alone, 0).panes[0]?.history).toEqual([
      { type: "module", module: "home" },
    ]);

    const beside = openInNewPane(initialLayout(), block("chat"));
    expect(dropCurrentRoute(beside, 1).panes).toHaveLength(1);
  });

  it("stops at both ends of the history", () => {
    const layout = initialLayout();
    expect(back(layout)).toEqual(layout);
    expect(forward(layout)).toEqual(layout);
  });
});

describe("layout panes", () => {
  it("opens a pane to the right of the focused one and focuses it", () => {
    let layout = openInNewPane(initialLayout(), docs);
    layout = focusPane(layout, 0);
    layout = openInNewPane(layout, tasks);
    expect(layout.panes.map((pane) => currentRoute(pane))).toEqual([
      { type: "module", module: "home" },
      tasks,
      docs,
    ]);
    expect(layout.focused).toBe(1);
  });

  it("keeps each pane's history separate", () => {
    let layout = splitFocused(navigate(initialLayout(), docs));
    layout = navigate(layout, block("a"));
    expect(routeOf(layout, 0)).toEqual(docs);
    expect(routeOf(layout, 1)).toEqual(block("a"));
    expect(routeOf(back(layout), 1)).toEqual(docs);
  });

  it("reuses the last pane once six are open", () => {
    let layout = initialLayout();
    for (const id of ["a", "b", "c", "d", "e", "f", "g"]) layout = openInNewPane(layout, block(id));
    expect(layout.panes).toHaveLength(6);
    expect(routeOf(layout)).toEqual(block("g"));
  });

  it("closes the focused pane, focuses a neighbour, never closes the last one", () => {
    let layout = openInNewPane(openInNewPane(initialLayout(), docs), tasks);
    layout = closeFocused(layout);
    expect(layout.panes).toHaveLength(2);
    expect(routeOf(layout)).toEqual(docs);
    layout = closeFocused(closeFocused(layout));
    expect(layout.panes).toHaveLength(1);
  });

  it("clamps focus moves and toggles maximize only with several panes", () => {
    expect(toggleMaximize(initialLayout()).maximized).toBe(false);
    const layout = openInNewPane(initialLayout(), docs);
    expect(focusPane(layout, 9).focused).toBe(1);
    expect(focusPane(layout, -3).focused).toBe(0);
    expect(toggleMaximize(layout).maximized).toBe(true);
    expect(closeFocused(toggleMaximize(layout)).maximized).toBe(false);
  });
});

describe("parseLayout", () => {
  it("round-trips a valid layout", () => {
    const layout = openInNewPane(navigate(initialLayout(), docs), block("a"));
    expect(parseLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
  });

  it("drops malformed panes and routes and falls back to home", () => {
    expect(parseLayout("nope").panes).toHaveLength(1);
    const parsed = parseLayout({
      panes: [
        {
          id: "p1",
          history: [{ type: "module", module: "nope" }, docs, { type: "block" }],
          index: 7,
        },
        { id: 3, history: [] },
      ],
      focused: 5,
      maximized: true,
    });
    expect(parsed.panes).toEqual([{ id: "p1", history: [docs], index: 0 }]);
    expect(parsed.focused).toBe(0);
    expect(parsed.maximized).toBe(false);
  });

  it("drops the routes of a removed module: a pane left with none closes", () => {
    const drive = { type: "module", module: "drive" };
    const parsed = parseLayout({
      panes: [
        { id: "p1", history: [docs, drive], index: 1 },
        { id: "p2", history: [drive], index: 0 },
      ],
      focused: 1,
      tree: {
        type: "split",
        id: "s1",
        direction: "row",
        children: [
          { type: "pane", id: "p1" },
          { type: "pane", id: "p2" },
        ],
      },
    });
    expect(parsed.panes).toEqual([{ id: "p1", history: [docs], index: 0 }]);
    expect(parsed.focused).toBe(0);
    expect(parsed.tree).toEqual({ type: "pane", id: "p1" });
    const only = parseLayout({ panes: [{ id: "p1", history: [drive], index: 0 }], focused: 0 });
    expect(only.panes[0]?.history).toEqual([{ type: "module", module: "home" }]);
  });

  it("drops panes saved on Forges, Repos or the agent", () => {
    const parsed = parseLayout({
      panes: [
        { id: "p1", history: [{ type: "module", module: "forges" }], index: 0 },
        { id: "p2", history: [{ type: "module", module: "agents" }], index: 0 },
        { id: "p3", history: [docs, { type: "module", module: "agent" }], index: 1 },
        { id: "p4", history: [{ type: "module", module: "repos" }, docs], index: 0 },
      ],
      focused: 0,
    });
    expect(parsed.panes.map((pane) => pane.history)).toEqual([[docs], [docs]]);
    const only = { id: "p1", history: [{ type: "module", module: "forges" }], index: 0 };
    expect(parseLayout({ panes: [only], focused: 0 }).panes[0]?.history).toEqual(
      initialLayout().panes[0]?.history,
    );
  });

  it("keeps panes saved on Docs or Tasks on that part of Notes", () => {
    const parsed = parseLayout({
      panes: [{ id: "p1", history: [docs, tasks], index: 0 }],
      focused: 0,
    });
    expect(parsed.panes[0]?.history).toEqual([docs, tasks]);
    expect(parsed.panes[0]?.index).toBe(0);
  });
});

describe("split tree", () => {
  const ids = (layout: Layout) => layout.panes.map((pane) => pane.id);
  const shape = (node: Layout["tree"]): unknown =>
    node.type === "pane" ? "pane" : { [node.direction]: node.children.map(shape) };

  it("splits side by side or stacked, and nests", () => {
    let layout = splitFocused(initialLayout(), "row");
    expect(shape(layout.tree)).toEqual({ row: ["pane", "pane"] });
    layout = splitFocused(layout, "column");
    expect(shape(layout.tree)).toEqual({ row: ["pane", { column: ["pane", "pane"] }] });
    layout = splitFocused(layout, "column");
    expect(shape(layout.tree)).toEqual({ row: ["pane", { column: ["pane", "pane", "pane"] }] });
  });

  it("collapses a split left with one pane when closing", () => {
    let layout = splitFocused(splitFocused(initialLayout(), "row"), "column");
    layout = closeFocused(layout);
    expect(shape(layout.tree)).toEqual({ row: ["pane", "pane"] });
    layout = closeFocused(layout);
    expect(shape(layout.tree)).toBe("pane");
    expect(layout.panes).toHaveLength(1);
  });

  it("moves focus by direction, like Ctrl-w h/j/k/l", () => {
    // [ A | B ]
    //     [ C ]
    let layout = splitFocused(initialLayout(), "row");
    layout = splitFocused(layout, "column");
    const [a, b, c] = ids(layout);
    const focusedId = (l: Layout) => l.panes[l.focused]?.id;
    expect(focusedId(layout)).toBe(c);
    expect(focusedId(focusDirection(layout, "up"))).toBe(b);
    expect(focusedId(focusDirection(layout, "left"))).toBe(a);
    expect(focusedId(focusDirection(layout, "right"))).toBe(c);
    const fromA = focusDirection(layout, "left");
    expect(focusedId(focusDirection(fromA, "right"))).toBe(b);
    expect(focusDirection(fromA, "down").focused).toBe(fromA.focused);
  });

  it("round-trips the tree and lays out old saved layouts side by side", () => {
    const layout = splitFocused(splitFocused(initialLayout(), "row"), "column");
    expect(parseLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);

    const old = { panes: layout.panes, focused: 0, maximized: false };
    expect(shape(parseLayout(old).tree)).toEqual({ row: ["pane", "pane", "pane"] });

    const broken = { ...JSON.parse(JSON.stringify(layout)), tree: { type: "pane", id: "ghost" } };
    expect(shape(parseLayout(broken).tree)).toEqual({ row: ["pane", "pane", "pane"] });
  });
});

describe("showBeside", () => {
  const note: Route = { type: "block", id: "note" };

  it("never replaces the focused pane, even at the pane cap", () => {
    let full = initialLayout();
    for (let index = 1; index < 6; index += 1) {
      full = openInNewPane(full, { type: "block", id: `b${index}` });
    }
    const shown = showBeside(full, note);
    expect(shown.panes).toHaveLength(6);
    expect(shown.focused).toBe(4);
    expect(currentRoute(shown.panes[5] as Pane)).toEqual({ type: "block", id: "b5" });
    expect(currentRoute(shown.panes[4] as Pane)).toEqual(note);
  });

  it("focuses a pane that already shows the route", () => {
    const opened = showBeside(initialLayout(), note);
    const again = showBeside({ ...opened, focused: 0, maximized: true }, note);
    expect(again.panes).toHaveLength(2);
    expect(again.focused).toBe(1);
    expect(again.maximized).toBe(false);
  });
});

describe("doc tabs", () => {
  const tabsOf = (layout: Layout) => layout.panes[0]?.tabs ?? [];
  const opened = (...ids: string[]) =>
    ids.reduce((layout, id) => withTab(navigate(layout, block(id)), 0, id), initialLayout());

  it("adds each doc once and keeps the newest twelve", () => {
    let layout = opened("a", "b", "a");
    expect(tabsOf(layout)).toEqual(["a", "b"]);
    expect(withTab(layout, 0, "b")).toBe(layout);
    layout = opened(...Array.from({ length: 14 }, (_, index) => `d${index}`));
    expect(tabsOf(layout)).toHaveLength(12);
    expect(tabsOf(layout)[0]).toBe("d2");
  });

  it("closing the tab shown shows its neighbour, the last one goes back", () => {
    let layout = navigate(opened("a", "b", "c"), block("b"));
    layout = closeTab(layout, 0, "b");
    expect(tabsOf(layout)).toEqual(["a", "c"]);
    expect(routeOf(layout)).toEqual(block("c"));
    layout = closeTab(layout, 0, "a");
    expect(routeOf(layout)).toEqual(block("c"));
    layout = closeTab(navigate(initialLayout(), docs), 0, "x");
    expect(routeOf(layout)).toEqual(docs);
    const single = closeTab(
      withTab(navigate(navigate(initialLayout(), docs), block("a")), 0, "a"),
      0,
      "a",
    );
    expect(tabsOf(single)).toEqual([]);
    expect(routeOf(single)).toEqual(docs);
  });

  it("keeps saved tabs and drops malformed ones", () => {
    const layout = parseLayout({
      panes: [{ id: "p1", history: [block("a")], index: 0, tabs: ["a", 3, "", "b"] }],
    });
    expect(tabsOf(layout)).toEqual(["a", "b"]);
  });
});
