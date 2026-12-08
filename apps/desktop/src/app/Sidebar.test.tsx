import { render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { Block_Serialize } from "../bindings";
import { Sidebar } from "./Sidebar";

afterEach(() => clearMocks());

const block = (id: string, kind: Block_Serialize["kind"], title: string): Block_Serialize => ({
  id,
  kind,
  title,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  archived_at: null,
  done_at: null,
});

function mockData(listed: unknown[]) {
  mockIPC((command, args) => {
    if (command === "list_blocks") {
      const { kind } = args as { kind: string | null };
      listed.push(kind);
      return [block("t1", "task", "Livrer"), block("d1", "doc", "Notes")].filter(
        (entry) => kind === null || entry.kind === kind,
      );
    }
    if (command === "mail_threads") return [{ id: "m1", subject: "Budget Q1" }];
    if (command === "block_summaries") {
      return [
        {
          block: block("t1", "task", "Livrer"),
          status: "todo",
          priority: null,
          due: null,
          remind_at: null,
          tags: [],
          in_vault: false,
        },
      ];
    }
    return [];
  });
}

describe("Sidebar", () => {
  it("lists recent tasks with their status, not a done-looking icon", async () => {
    const listed: unknown[] = [];
    mockData(listed);
    render(() => <Sidebar module="tasks" />);
    await screen.findByText("Livrer");
    expect(screen.queryByText("Notes")).toBeNull();
    expect(listed).toEqual(["task"]);
    await waitFor(() => expect(screen.getByLabelText("To do")).toBeTruthy());
  });

  it("lists recent mail threads under Mail", async () => {
    mockData([]);
    render(() => <Sidebar module="mail" />);
    await screen.findByText("Budget Q1");
  });

  it("shows no recents on Home or in modules without blocks", async () => {
    const listed: unknown[] = [];
    mockData(listed);
    render(() => (
      <>
        <Sidebar module="home" />
        <Sidebar module="calendar" />
        <Sidebar module="repos" />
      </>
    ));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText("Recent")).toBeNull();
    expect(listed).toEqual([]);
  });
});
