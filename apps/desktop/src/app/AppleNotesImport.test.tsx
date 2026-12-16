import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { AppleNotesImport as Imported } from "../bindings";
import { AppleNotesImport } from "./AppleNotesImport";

afterEach(() => clearMocks());

const NOTHING: Imported = {
  imported: 0,
  already: 0,
  locked: 0,
  deleted: 0,
  failed: [],
  incomplete: [],
  cancelled: false,
};

function open(handlers: Record<string, () => unknown>): string[] {
  const calls: string[] = [];
  mockIPC(
    (command) => {
      calls.push(command);
      return command in handlers ? handlers[command]?.() : null;
    },
    { shouldMockEvents: true },
  );
  render(() => <AppleNotesImport />);
  fireEvent.click(screen.getByRole("button", { name: "Import from Apple Notes" }));
  return calls;
}

const folder = { notes_folder: () => "/Users/ana/Documents/Orbit" };

async function start(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Import" }));
}

describe("Import from Apple Notes", () => {
  it("says what happens, shows progress, then the result", async () => {
    let finish: (result: Imported) => void = () => {};
    const calls = open({
      ...folder,
      import_apple_notes: () =>
        new Promise<Imported>((resolve) => {
          finish = resolve;
        }),
    });
    expect(await screen.findByText(/Nothing changes in Apple Notes/)).toBeTruthy();
    expect(calls).not.toContain("import_apple_notes");
    await start();

    expect(await screen.findByText("Reading the list of your notes…")).toBeTruthy();
    await waitFor(() => expect(calls).toContain("import_apple_notes"));
    await emit("apple-notes-import", { done: 1, total: 4 });
    const bar = await screen.findByRole("progressbar");
    await waitFor(() => expect(bar.getAttribute("aria-valuenow")).toBe("25"));
    expect(screen.getByText("1 / 4")).toBeTruthy();

    finish({ ...NOTHING, imported: 2, locked: 1, failed: ["Broken", ""], incomplete: ["Trip"] });
    expect(await screen.findByText("Notes imported: 2")).toBeTruthy();
    expect(screen.getByText("Locked, left in Apple Notes")).toBeTruthy();
    expect(screen.queryByText("Already imported")).toBeNull();
    for (const name of ["Broken", "Untitled", "Trip"]) expect(screen.getByText(name)).toBeTruthy();
    const done = screen.getByRole("button", { name: "Done" });
    expect(document.activeElement).toBe(done);
    fireEvent.click(done);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("stops the import, then says what was done", async () => {
    let finish: (result: Imported) => void = () => {};
    const calls = open({
      ...folder,
      import_apple_notes: () =>
        new Promise<Imported>((resolve) => {
          finish = resolve;
        }),
      cancel_apple_notes_import: () => finish({ ...NOTHING, imported: 3, cancelled: true }),
    });
    await start();
    await waitFor(() => expect(calls).toContain("import_apple_notes"));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Import stopped. Notes imported: 3")).toBeTruthy();
  });

  it("shows a refusal and lets the user try again", async () => {
    open({
      ...folder,
      import_apple_notes: () => {
        throw { kind: "Invalid", message: "Orbit isn't allowed to read Apple Notes." };
      },
    });
    await start();
    expect((await screen.findByRole("alert")).textContent).toContain("isn't allowed");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("asks for a notes folder first", async () => {
    open({ notes_folder: () => null });
    expect(await screen.findByText(/Orbit has no notes folder yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
  });
});
