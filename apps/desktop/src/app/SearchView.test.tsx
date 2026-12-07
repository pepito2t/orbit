import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { SearchView } from "./SearchView";

afterEach(() => clearMocks());

describe("SearchView", () => {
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

    const input = screen.getByRole("textbox", { name: "Rechercher" });
    fireEvent.input(input, { target: { value: "budg" } });
    const mark = await screen.findByText("budget");
    expect(mark.tagName).toBe("MARK");
    expect(calls.at(-1)).toMatchObject({ query: "budg", kinds: [], tags: [], allTags: false });

    fireEvent.click(screen.getByRole("button", { name: "Tâche" }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ kinds: ["task"] }));

    fireEvent.keyDown(input, { key: "ArrowDown" });
    const list = screen.getByRole("listbox", { name: "Résultats de recherche" });
    expect(document.activeElement).toBe(list);
    fireEvent.keyDown(list, { key: "l" });
    await screen.findByText("Corps complet");
    fireEvent.keyDown(list, { key: "h" });
    await waitFor(() => expect(screen.queryByText("Corps complet")).toBeNull());
  });
});
