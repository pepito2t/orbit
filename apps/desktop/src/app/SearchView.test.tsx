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
            target: { type: "block", id: "doc-1", kind: "doc" },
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
    expect(calls.at(-1)).toMatchObject({
      query: "budg",
      filter: { kinds: [], sources: [], tags: [], all_tags: false },
    });

    expect(screen.queryByRole("button", { name: "Task" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Doc" }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ filter: { kinds: ["doc"] } }));
    // Mail is indexed as threads: the filter must ask for that kind.
    fireEvent.click(screen.getByRole("button", { name: "Mail thread" }));
    await waitFor(() =>
      expect(calls.at(-1)).toMatchObject({ filter: { kinds: ["doc", "mail_thread"] } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mail thread" }));
    fireEvent.click(screen.getByRole("button", { name: "WhatsApp" }));
    await waitFor(() =>
      expect(calls.at(-1)).toMatchObject({ filter: { kinds: ["doc"], sources: ["whatsapp"] } }),
    );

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

  it("opens a message result in its chat and an event in the calendar", async () => {
    mockIPC((command) => {
      if (command === "search")
        return [
          {
            target: { type: "whatsapp", chat: "ana@s.whatsapp.net" },
            title: "Ana",
            snippet: "See you at the budget meeting",
            highlights: [{ start: 18, end: 24 }],
          },
          {
            target: { type: "event", id: "ev-1" },
            title: "Budget review",
            snippet: "",
            highlights: [],
          },
        ];
      if (command === "calendar_event")
        return { id: "ev-1", all_day: true, start_date: "2026-12-20", start: null };
      return [];
    });
    const { layout } = await import("./state");
    const { whatsappChat } = await import("./whatsapp");
    const { eventToShow } = await import("./calendar");
    render(() => <SearchView paneIndex={0} />);
    fireEvent.input(screen.getByRole("textbox", { name: "Search" }), {
      target: { value: "budget" },
    });
    const list = await screen.findByRole("listbox", { name: "Search results" });
    await screen.findByText("Ana");
    fireEvent.keyDown(list, { key: "Enter" });
    expect(whatsappChat()).toBe("ana@s.whatsapp.net");
    const current = () => layout.panes[layout.focused];
    expect(current()?.history[current()?.index ?? 0]).toEqual({
      type: "module",
      module: "whatsapp",
    });

    fireEvent.click(screen.getByText("Budget review"));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(eventToShow()?.id).toBe("ev-1"));
    expect(current()?.history[current()?.index ?? 0]).toEqual({
      type: "module",
      module: "calendar",
    });
  });

  it("finds the search as it was when you come back from a result", async () => {
    mockIPC(() => []);
    const first = render(() => <SearchView paneIndex={0} />);
    fireEvent.input(screen.getByRole("textbox", { name: "Search" }), {
      target: { value: "budget" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Event" }));
    first.unmount();

    render(() => <SearchView paneIndex={0} />);
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: "Search" });
    expect(input.value).toBe("budget");
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 6]);
    expect(screen.getByRole("button", { name: "Event" }).getAttribute("aria-pressed")).toBe("true");
  });
});
