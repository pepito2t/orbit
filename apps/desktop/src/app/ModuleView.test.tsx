import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { Block_Serialize } from "../bindings";
import { notifyDataChanged } from "./blocks";
import { ModuleView } from "./ModuleView";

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
});
