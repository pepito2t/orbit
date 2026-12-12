import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { AgentSidebar, AgentView } from "./AgentView";
import { agentItem, setAgentItem } from "./agents";

afterEach(() => {
  clearMocks();
  setAgentItem(null);
});

const block = (id: string, kind: string, title: string) => ({
  id,
  kind,
  title,
  created_at: "",
  updated_at: new Date().toISOString(),
  archived_at: null,
  done_at: null,
});

const PRICING = {
  id: "c1",
  title: "Pricing questions",
  provider: "Claude",
  model: "m",
  running: false,
  orchestrator: null,
  entries: [
    {
      role: "user",
      text: "What changed in pricing?",
      tool: null,
      input: null,
      error: false,
      at: 0,
    },
  ],
  pending: [],
};

describe("Agent module", () => {
  it("lists conversations then code sessions, opens one and deletes it after asking", async () => {
    const deleted: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "list_blocks") {
        const kind = (args as { kind: string }).kind;
        return kind === "agent_chat"
          ? [block("c1", "agent_chat", "Pricing questions")]
          : [block("s1", "code_session", "Fix settings audit")];
      }
      if (command === "agent_chat") return PRICING;
      if (command === "get_block") return block("c1", "agent_chat", "Pricing questions");
      if (command === "delete_agent_chat") deleted.push(args);
      if (command === "agent_skills" || command === "ai_providers") return [];
      return null;
    });
    render(() => (
      <>
        <AgentSidebar />
        <AgentView />
      </>
    ));

    const list = await screen.findByRole("listbox", { name: "Conversations" });
    await screen.findByText("Fix settings audit");
    expect(list.textContent).toMatch(/Today.*Pricing questions.*Code sessions.*Fix settings audit/);

    fireEvent.click(screen.getByText("Pricing questions"));
    expect(await screen.findByText("What changed in pricing?")).toBeTruthy();

    const user = userEvent.setup();
    await user.pointer({
      keys: "[MouseRight]",
      target: screen.getAllByText("Pricing questions")[0] as Element,
    });
    await user.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    await user.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() => expect(deleted).toEqual([{ id: "c1" }]));
    expect(agentItem()).toBeNull();
    expect(await screen.findByText("What are we working on?")).toBeTruthy();
  });
});
