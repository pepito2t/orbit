import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Block_Serialize, BlockKind } from "../bindings";
import { App } from "./App";
import { dismissToast, showToast } from "./state";

const blocks: Block_Serialize[] = [];
const renames: string[] = [];

function addBlock(kind: BlockKind, title: string): Block_Serialize {
  const now = new Date().toISOString();
  const block = {
    id: `id-${blocks.length + 1}`,
    kind,
    title,
    created_at: now,
    updated_at: now,
    archived_at: null,
    done_at: null,
  };
  blocks.unshift(block);
  return block;
}

beforeAll(() => {
  addBlock("doc", "Plan de lancement");
  mockIPC((command, args) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    switch (command) {
      case "list_blocks":
        return blocks.filter((block) => payload.kind === null || block.kind === payload.kind);
      case "search_blocks":
        return blocks.filter((block) =>
          block.title.toLowerCase().includes(String(payload.query).toLowerCase()),
        );
      case "get_block":
        return blocks.find((block) => block.id === payload.id) ?? null;
      case "create_block":
        return addBlock(payload.kind as BlockKind, String(payload.title));
      case "block_summaries":
        return (payload.ids as string[])
          .map((id) => blocks.find((block) => block.id === id))
          .filter((block) => block !== undefined)
          .map((block) => ({
            block,
            status: null,
            priority: null,
            due: null,
            remind_at: null,
            tags: [],
            assignees: [],
            favorite: false,
            in_vault: false,
          }));
      case "home_feed":
        return blocks.map((block) => ({
          summary: {
            block,
            status: null,
            priority: null,
            due: null,
            remind_at: null,
            tags: [],
            assignees: [],
            favorite: false,
            in_vault: false,
          },
          unread: true,
        }));
      case "mark_read":
      case "set_archived":
        return null;
      case "trello_status":
        return {
          available: true,
          accounts: [{ id: "a1", name: "Ada", username: "ada", avatar_url: null, revoked: false }],
        };
      case "trello_boards":
        return [
          { id: "b1", name: "Launch", workspace: null, workspace_id: null, url: "", account: "a1" },
        ];
      case "trello_board":
        return { columns: [{ id: "l1", name: "To do" }], cards: [], labels: [], members: [] };
      case "get_doc":
        return { snapshot: null, markdown: "", vault: null, version: null, file_edit: null };
      case "docs_to_render":
      case "list_backlinks":
      case "list_vaults":
      case "list_tags":
        return [];
      case "set_locale":
        return null;
      case "telegram_status":
        return { available: false, signed_in: false, unread: 0 };
      case "whatsapp_status":
        return { signed_in: false, pairing: null, unread: 0 };
      case "plugin:event|listen":
        return 1;
      case "plugin:event|unlisten":
        return null;
      case "rename_block":
        renames.push(String(payload.title));
        return blocks.find((block) => block.id === payload.id);
      default:
        throw new Error(`unexpected command ${command}`);
    }
  });
});

afterAll(() => clearMocks());

/** Sends a key the way the browser does: to the focused element, bubbling up to window. */
function press(init: KeyboardEventInit): void {
  fireEvent.keyDown(document.activeElement ?? document.body, init);
}

const focusedPaneIndex = () =>
  document.activeElement?.closest("[data-pane-index]")?.getAttribute("data-pane-index");

describe("App keyboard journey", () => {
  // One test walks ~40 awaited steps across the whole app; the default 5 s is measured in
  // idle time, and a parallel run (CI, other suites) multiplies it.
  it("can be driven entirely from the keyboard", { timeout: 30_000 }, async () => {
    render(() => <App />);

    const home = await screen.findByRole("listbox", { name: "Home" });
    await waitFor(() => expect(document.activeElement).toBe(home));
    const sidebar = () => screen.queryByRole("complementary", { name: /^Sidebar/ });
    expect(sidebar()).toBeNull();

    press({ key: "j", code: "KeyJ" });
    expect(home.querySelector('[aria-selected="true"]')?.textContent).toContain(
      "Plan de lancement",
    );

    press({ key: "Enter", code: "Enter" });
    await screen.findByRole("complementary", { name: "Preview" });
    press({ key: "Enter", code: "Enter" });
    const title = await screen.findByRole("heading", { level: 1, name: "Plan de lancement" });
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(sidebar()).not.toBeNull();

    press({ key: "“", code: "BracketLeft", altKey: true });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("listbox", { name: "Home" })),
    );

    press({ key: "g", code: "KeyG" });
    press({ key: "t", code: "KeyT" });
    const tasks = await screen.findByRole("listbox", { name: "Trello board" });
    await waitFor(() => expect(document.activeElement).toBe(tasks));

    press({ key: "\\", code: "Backslash", ctrlKey: true });
    await waitFor(() =>
      expect(screen.getAllByRole("listbox", { name: "Trello board" })).toHaveLength(2),
    );
    await waitFor(() => expect(focusedPaneIndex()).toBe("1"));

    press({ key: "H", code: "KeyH", shiftKey: true });
    await waitFor(() => expect(focusedPaneIndex()).toBe("0"));

    press({ key: "Escape", code: "Escape", ctrlKey: true });
    await waitFor(() =>
      expect(screen.getAllByRole("listbox", { name: "Trello board" })).toHaveLength(1),
    );
    await waitFor(() => expect(focusedPaneIndex()).toBe("0"));

    press({ key: "k", code: "KeyK", ctrlKey: true });
    const search = await screen.findByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(search));
    fireEvent.input(search, { target: { value: "plan" } });
    // Kobalte hides the panes behind a dialog only a timer and a frame later: their selected
    // rows stay in the accessibility tree until then, so look inside the palette.
    const palette = screen.getByRole("dialog", { name: "Command palette" });
    await waitFor(() =>
      expect(within(palette).getByRole("option", { selected: true }).textContent).toContain("Plan"),
    );
    press({ key: "Enter", code: "Enter" });
    const opened = await screen.findByRole("heading", { level: 1, name: "Plan de lancement" });
    await waitFor(() => expect(document.activeElement).toBe(opened));

    press({ key: "g", code: "KeyG" });
    press({ key: "d", code: "KeyD" });
    await screen.findByRole("listbox", { name: "Docs" });
    press({ key: "c", code: "KeyC" });
    const titleInput = await screen.findByRole("textbox", { name: "Title" });
    await waitFor(() => expect(document.activeElement).toBe(titleInput));
    fireEvent.input(titleInput, { target: { value: "Spec des notifications" } });
    fireEvent.submit(titleInput.closest("form") as HTMLFormElement);
    const created = await screen.findByRole("heading", {
      level: 1,
      name: "Spec des notifications",
    });
    await waitFor(() => expect(document.activeElement).toBe(created));

    screen.getByRole("button", { name: "Settings" }).focus();
    press({ key: "Escape", code: "Escape" });
    expect(document.activeElement).toBe(created);

    press({ key: "g", code: "KeyG" });
    press({ key: "d", code: "KeyD" });
    const docs = await screen.findByRole("listbox", { name: "Docs" });
    await waitFor(() => expect(document.activeElement).toBe(docs));
    screen.getByRole("button", { name: /^Docs/ }).focus();
    press({ key: "g", code: "KeyG" });
    press({ key: "d", code: "KeyD" });
    await waitFor(() => expect(document.activeElement).toBe(docs));

    const pane = docs.closest<HTMLElement>("[data-pane-index]");
    pane?.focus();
    await waitFor(() => expect(document.activeElement).toBe(docs));

    // Clearing the title by accident must not rename the block.
    press({ key: "Enter", code: "Enter" });
    await screen.findByRole("complementary", { name: "Preview" });
    press({ key: "Enter", code: "Enter" });
    const heading = await screen.findByRole("heading", { level: 1 });
    heading.focus();
    press({ key: "Enter", code: "Enter" });
    const titleField = await screen.findByRole("textbox", { name: "Title" });
    await waitFor(() => expect(document.activeElement).toBe(titleField));
    fireEvent.input(titleField, { target: { value: "   " } });
    fireEvent.keyDown(titleField, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull());
    expect(renames).toEqual([]);
  });
});

describe("toasts", () => {
  it("offers its actions as buttons and shows the progress of a download", async () => {
    render(() => <App />);
    const update = vi.fn();
    showToast("Orbit 0.2.0 is available.", "info", {
      actions: [
        { label: "Update", run: update },
        { label: "Dismiss", run: dismissToast },
      ],
    });
    fireEvent.click(await screen.findByRole("button", { name: "Update" }));
    expect(update).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByText("Orbit 0.2.0 is available.")).toBeNull());

    showToast("Downloading Orbit 0.2.0…", "info", { progress: 42 });
    expect(
      (await screen.findByText("Downloading Orbit 0.2.0…")).closest('[role="status"]'),
    ).toBeTruthy();
    expect(screen.getByText("42%")).toBeTruthy();
    dismissToast();
  });
});
