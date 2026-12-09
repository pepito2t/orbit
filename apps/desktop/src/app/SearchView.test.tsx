import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { SearchView } from "./SearchView";

afterEach(() => clearMocks());

describe("SearchView", () => {
  it("leaves the field with Escape: clear first, then go back", async () => {
    mockIPC(() => []);
    const { updateLayout, layout } = await import("./state");
    const { navigate } = await import("./layout");
    updateLayout((current) =>
      navigate(navigate(current, { type: "module", module: "docs" }), {
        type: "module",
        module: "search",
      }),
    );
    render(() => <SearchView paneIndex={0} />);
    const input = screen.getByRole("textbox", { name: "Search" });
    fireEvent.input(input, { target: { value: "zzz" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect((input as HTMLInputElement).value).toBe("");
    fireEvent.keyDown(input, { key: "Escape" });
    const pane = layout.panes[layout.focused];
    expect(pane?.history[pane.index]).toEqual({ type: "module", module: "docs" });
  });

  it("searches as you type, highlights matches and previews with l", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "search") {
        calls.push(args);
        return [
          {
            id: "doc-1",
            kind: "doc",
            title: "Réunion équipe",
            snippet: "Ordre du jour : budget et recrutement.",
            highlights: [{ start: 16, end: 22 }],
          },
        ];
      }
      if (command === "get_doc")
        return { snapshot: null, markdown: "Corps complet", vault: null, version: null };
      return [];
    });
    render(() => <SearchView paneIndex={0} />);

    const input = screen.getByRole("textbox", { name: "Search" });
    fireEvent.input(input, { target: { value: "budg" } });
    const mark = await screen.findByText("budget");
    expect(mark.tagName).toBe("MARK");
    expect(calls.at(-1)).toMatchObject({ query: "budg", kinds: [], tags: [], allTags: false });

    fireEvent.click(screen.getByRole("button", { name: "Task" }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ kinds: ["task"] }));
    // Mail is indexed as threads: the filter must ask for that kind.
    fireEvent.click(screen.getByRole("button", { name: "Mail thread" }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ kinds: ["task", "mail_thread"] }));
    fireEvent.click(screen.getByRole("button", { name: "Mail thread" }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ kinds: ["task"] }));

    fireEvent.keyDown(input, { key: "ArrowDown" });
    const list = screen.getByRole("listbox", { name: "Search results" });
    expect(document.activeElement).toBe(list);
    fireEvent.keyDown(list, { key: "l" });
    await screen.findByText("Corps complet");
    fireEvent.keyDown(list, { key: "h" });
    await waitFor(() => expect(screen.queryByText("Corps complet")).toBeNull());

    // The same with the mouse: a click previews, Close hides it.
    fireEvent.click(screen.getByText("Réunion équipe"));
    await screen.findByText("Corps complet");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByText("Corps complet")).toBeNull());
  });
});
