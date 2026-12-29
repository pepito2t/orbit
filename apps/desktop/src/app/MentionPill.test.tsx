import { render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskStatus } from "../bindings";
import { notifyDataChanged } from "./blocks";
import { MentionPill } from "./MentionPill";

afterEach(() => clearMocks());

describe("MentionPill", () => {
  it("follows the mentioned task's status live", async () => {
    let status: TaskStatus = "todo";
    mockIPC((command) =>
      command === "block_summaries"
        ? [
            {
              block: {
                id: "task-1",
                kind: "task",
                title: "Livrer la phase 2",
                created_at: "2026-12-07T10:00:00Z",
                updated_at: "2026-12-07T10:00:00Z",
                archived_at: null,
                done_at: null,
              },
              status,
              priority: null,
              due: null,
              remind_at: null,
              tags: [],
              assignees: [],
              favorite: false,
              in_vault: false,
            },
          ]
        : null,
    );
    render(() => <MentionPill attrs={{ id: "task-1", label: "ancien titre", wiki: null }} />);

    await screen.findByText("Livrer la phase 2");
    expect(screen.getByLabelText("To do")).toBeTruthy();

    status = "done";
    notifyDataChanged();
    await waitFor(() => expect(screen.getByLabelText("Done")).toBeTruthy());
  });

  it("reads as plain text when its block was an agent chat", async () => {
    mockIPC((command) => (command === "block_summaries" ? [] : null));
    render(() => <MentionPill attrs={{ id: "chat-1", label: "Plan the week", wiki: null }} />);
    await waitFor(() =>
      expect(screen.getByText("Plan the week").getAttribute("title")).toBe("Target not found"),
    );
  });
});
