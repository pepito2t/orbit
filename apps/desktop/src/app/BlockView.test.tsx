import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { BlockView } from "./BlockView";
import { notifyDataChanged } from "./blocks";
import { setDocToWrite } from "./state";

afterEach(() => clearMocks());

describe("BlockView", () => {
  it("says that a removed kind of block, an old agent chat, is gone", async () => {
    mockIPC((command) => (command === "block_summaries" ? [] : null));
    render(() => <BlockView id="c1" paneIndex={0} focused={false} />);
    expect(await screen.findByText("This block no longer exists.")).toBeTruthy();
  });

  const mockDoc = (saved: { snapshot: number[] | null }) =>
    mockIPC((command, args) => {
      if (command === "block_summaries")
        return [
          {
            block: {
              id: "d1",
              kind: "doc",
              title: "Plan",
              created_at: "2026-12-07T10:00:00Z",
              updated_at: "2026-12-07T10:00:00Z",
              archived_at: null,
              done_at: null,
            },
            tags: [],
            favorite: false,
            in_vault: false,
          },
        ];
      if (command === "get_doc")
        return {
          snapshot: saved.snapshot,
          base_snapshot: null,
          markdown: "",
          vault: null,
          version: saved.snapshot ? 2 : null,
          file_edit: null,
        };
      if (command === "save_doc") {
        saved.snapshot = (args as { snapshot: number[] }).snapshot;
        return 2;
      }
      return command === "rename_block" || command === "current_user" ? null : [];
    });

  it("puts the cursor in a new doc, and keeps it there once the doc is saved", async () => {
    const saved = { snapshot: null as number[] | null };
    mockDoc(saved);
    setDocToWrite("d1");
    render(() => <BlockView id="d1" paneIndex={0} focused={false} />);
    const text = await screen.findByLabelText("Content");
    await waitFor(() => expect(document.activeElement).toBe(text));

    text.innerHTML = "<p>First words</p>";
    await waitFor(() => expect(saved.snapshot).not.toBeNull(), { timeout: 3000 });
    notifyDataChanged();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByLabelText("Content")).toBe(text);
    expect(document.activeElement).toBe(text);
  });

  it("goes from the title to the text on Enter, and never takes the focus back from a click", async () => {
    mockDoc({ snapshot: null });
    render(() => <BlockView id="d1" paneIndex={0} focused={false} />);
    const text = await screen.findByLabelText("Content");
    fireEvent.dblClick(screen.getByRole("heading", { name: "Plan" }));
    let input = await screen.findByRole("textbox", { name: "Title" });
    fireEvent.input(input, { target: { value: "New plan" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(document.activeElement).toBe(text));

    fireEvent.dblClick(await screen.findByRole("heading", { name: "Plan" }));
    input = await screen.findByRole("textbox", { name: "Title" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    text.focus();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.activeElement).toBe(text);
  });
});
