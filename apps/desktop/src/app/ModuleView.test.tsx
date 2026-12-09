import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { Block_Serialize } from "../bindings";
import { expectResizable } from "../ui/expect-resizable";
import { notifyDataChanged } from "./blocks";
import { BlockPreview, ModuleView, previewLines } from "./ModuleView";

const doc = (id: string, title: string): Block_Serialize => ({
  id,
  kind: "doc",
  title,
  created_at: "2026-12-07T10:00:00Z",
  updated_at: "2026-12-07T10:00:00Z",
  archived_at: null,
  done_at: null,
});

afterEach(() => clearMocks());

describe("ModuleView", () => {
  it("keeps the same block selected when a new one appears above it", async () => {
    const docs = [doc("a", "Alpha"), doc("b", "Bravo"), doc("c", "Charlie")];
    mockIPC((command) => (command === "list_blocks" ? [...docs] : null));
    render(() => <ModuleView module="docs" paneIndex={0} focused onOpen={() => {}} />);

    const list = await screen.findByRole("listbox", { name: "Docs" });
    fireEvent.keyDown(list, { key: "j" });
    fireEvent.keyDown(list, { key: "j" });
    const selected = () => list.querySelector('[aria-selected="true"]')?.textContent ?? "";
    expect(selected()).toContain("Charlie");

    docs.unshift(doc("new", "Nouveau doc"));
    notifyDataChanged();
    await waitFor(() => expect(list.textContent).toContain("Nouveau doc"));
    expect(selected()).toContain("Charlie");
  });

  it("shows the preview only after Enter, then Enter opens and Esc closes", async () => {
    const opened: string[] = [];
    mockIPC((command) => (command === "list_blocks" ? [doc("a", "Alpha")] : null));
    render(() => (
      <ModuleView module="docs" paneIndex={0} focused onOpen={(b) => opened.push(b.id)} />
    ));
    const list = await screen.findByRole("listbox", { name: "Docs" });
    await waitFor(() => expect(list.textContent).toContain("Alpha"));
    expect(screen.queryByRole("complementary", { name: "Preview" })).toBeNull();

    fireEvent.keyDown(list, { key: "Enter" });
    expectResizable(await screen.findByRole("complementary", { name: "Preview" }));
    expect(opened).toEqual([]);

    fireEvent.keyDown(list, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "Preview" })).toBeNull();

    fireEvent.keyDown(list, { key: "Enter" });
    await screen.findByRole("complementary", { name: "Preview" });
    fireEvent.keyDown(list, { key: "Enter" });
    expect(opened).toEqual(["a"]);
  });

  it("opens the pane on a click, not on j/k, and a double-click opens the doc", async () => {
    const opened: string[] = [];
    mockIPC((command) =>
      command === "list_blocks" ? [doc("a", "Alpha"), doc("b", "Bravo")] : null,
    );
    render(() => (
      <ModuleView module="docs" paneIndex={0} focused onOpen={(b) => opened.push(b.id)} />
    ));
    const list = await screen.findByRole("listbox", { name: "Docs" });
    await waitFor(() => expect(list.textContent).toContain("Bravo"));

    fireEvent.keyDown(list, { key: "j" });
    expect(screen.queryByRole("complementary", { name: "Preview" })).toBeNull();

    fireEvent.click(within(list).getByText("Alpha"));
    const pane = await screen.findByRole("complementary", { name: "Preview" });
    expect(pane.textContent).toContain("Alpha");

    fireEvent.click(within(list).getByText("Bravo"));
    await waitFor(() =>
      expect(screen.getByRole("complementary", { name: "Preview" }).textContent).toContain("Bravo"),
    );

    fireEvent.dblClick(within(list).getByText("Bravo"));
    expect(opened).toEqual(["b"]);
  });

  it("previews a doc's first lines as plain text", async () => {
    mockIPC((command) =>
      command === "get_doc"
        ? { markdown: "# Plan\n\n- [ ] **Livrer** la [démo](https://x.test)\n<b>brut</b>" }
        : null,
    );
    render(() => <BlockPreview block={doc("a", "Alpha")} />);
    await screen.findByText("Livrer la démo");
    expect(screen.getByText("Plan").tagName).toBe("P");
    expect(screen.getByText("<b>brut</b>")).toBeTruthy();
  });

  it("previews the last exchange of an agent conversation", async () => {
    mockIPC((command) =>
      command === "agent_chat"
        ? {
            entries: [
              { role: "user", text: "Bonjour", tool: null, input: null, error: false },
              { role: "assistant", text: "Salut", tool: null, input: null, error: false },
              { role: "user", text: "Résume mes mails", tool: null, input: null, error: false },
              { role: "tool", text: "{}", tool: "search", input: null, error: false },
              {
                role: "assistant",
                text: "Trois mails urgents.",
                tool: null,
                input: null,
                error: false,
              },
            ],
          }
        : null,
    );
    render(() => <BlockPreview block={{ ...doc("c", "Chat"), kind: "agent_chat" }} />);
    await screen.findByText("Trois mails urgents.");
    expect(screen.getByText("Résume mes mails")).toBeTruthy();
    expect(screen.queryByText("Bonjour")).toBeNull();
  });

  it("keeps at most the first lines", () => {
    const text = Array.from({ length: 40 }, (_, index) => `Ligne ${index}`).join("\n\n");
    expect(previewLines(text)).toHaveLength(15);
    expect(previewLines("```ts\ncode\n```\n---\n> Citation", 5)).toEqual(["code", "Citation"]);
  });
});
