import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { AgentsSidebar } from "./AgentsSidebar";
import { AgentsView } from "./AgentsView";
import { setAgentsChat } from "./agents";

afterEach(() => {
  clearMocks();
  setAgentsChat(null);
});

const DAY_MS = 24 * 60 * 60 * 1000;
const chat = (id: string, title: string, daysAgo: number) => ({
  id,
  kind: "agent_chat",
  title,
  created_at: "",
  updated_at: new Date(Date.now() - daysAgo * DAY_MS).toISOString(),
  archived_at: null,
  done_at: null,
});

const VIEW = {
  id: "old",
  title: "Budget review",
  provider: "Claude",
  model: "m",
  running: true,
  orchestrator: null,
  entries: [
    { role: "user", text: "Review the budget", tool: null, input: null, error: false, at: 0 },
  ],
  pending: [],
};

describe("Agents page", () => {
  it("groups chats by date, opens one in the page and starts a new one from the sidebar", async () => {
    const cancelled: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "list_blocks") {
        return [chat("new", "Launch plan", 0), chat("old", "Budget review", 30)];
      }
      if (command === "agent_chat") return VIEW;
      if (command === "cancel_agent") cancelled.push(args);
      if (command === "agent_skills" || command === "ai_providers") return [];
      return null;
    });
    render(() => (
      <>
        <AgentsSidebar />
        <AgentsView />
      </>
    ));

    expect(await screen.findByRole("heading", { name: "What are we working on?" })).toBeTruthy();
    const list = await screen.findByRole("listbox", { name: "Conversations" });
    await screen.findByText("Budget review");
    expect(list.textContent).toMatch(/Today.*Launch plan.*Older.*Budget review/);

    fireEvent.click(screen.getByText("Budget review"));
    expect(await screen.findByText("Review the budget")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "What are we working on?" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(cancelled).toEqual([{ chatId: "old" }]);

    fireEvent.click(screen.getByRole("button", { name: /New conversation/ }));
    expect(await screen.findByRole("heading", { name: "What are we working on?" })).toBeTruthy();
  });

  it("puts a suggestion in the composer", async () => {
    mockIPC((command) => (command === "list_blocks" || command === "agent_skills" ? [] : null));
    render(() => <AgentsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Plan my day" }));
    const field = screen.getByRole("textbox", { name: "Message to the agent" });
    await waitFor(() => expect((field as HTMLTextAreaElement).value).toBe("Plan my day"));
    expect(screen.queryByRole("button", { name: "Plan my day" })).toBeNull();
  });
});
