import { render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { NotesFolderNotice } from "./NotesFolderNotice";

afterEach(() => clearMocks());

describe("NotesFolderNotice", () => {
  it("says the folder is unavailable and retries on demand", async () => {
    let available = false;
    const calls: string[] = [];
    mockIPC((command) => {
      calls.push(command);
      if (command === "retry_notes_folder") {
        available = true;
        return true;
      }
      return command === "notes_folder_available" ? available : null;
    });
    render(() => <NotesFolderNotice />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Notes folder unavailable");
    screen.getByRole("button", { name: "Retry" }).click();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(calls).toContain("retry_notes_folder");
  });

  it("shows nothing while the folder is there", async () => {
    mockIPC((command) => (command === "notes_folder_available" ? true : null));
    render(() => <NotesFolderNotice />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
