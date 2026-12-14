import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { CodeSessionView } from "../bindings";
import { AgentPanel } from "./AgentPanel";
import { CodeChildren } from "./CodeChildren";
import { setCodeKind, setPanelMode, setPanelOrchestrator } from "./code";

afterEach(() => {
  clearMocks();
  setPanelMode("chat");
  setCodeKind("agent");
  setPanelOrchestrator(null);
});

const child: CodeSessionView = {
  id: "s1",
  title: "Corrige le parseur",
  agent: "codex",
  mode: "accept_edits",
  repo: "/Users/me/Code/orbit",
  folder: "/Users/me/Code/orbit-orbit/corrige-abc123",
  branch: "orbit/corrige-abc123",
  items: [{ type: "file_edit", path: "src/parse.rs" }],
  running: true,
  pending: [{ id: "call-1", name: "command", input: "cargo test", target: null, before: null }],
  orchestrator_id: "o1",
};

describe("CodeChildren", () => {
  it("shows each session an orchestrator started and relays its questions", async () => {
    const answers: unknown[] = [];
    let opened: string | null = null;
    mockIPC((command, args) => {
      if (command === "code_children") return [child];
      if (command === "answer_code_call") answers.push(args);
      return null;
    });
    render(() => <CodeChildren chatId="o1" onOpen={(id) => (opened = id)} />);
    expect(await screen.findByText("Corrige le parseur")).toBeTruthy();
    expect(
      screen.getByText(/Codex · orbit · orbit\/corrige-abc123 · Waiting for your answer/),
    ).toBeTruthy();
    expect(screen.getByText("Edited src/parse.rs")).toBeTruthy();
    const card = screen.getByRole("alertdialog", { name: "Action to confirm" });
    expect(card.textContent).toContain("Codex asks to use command");
    expect(card.querySelector("kbd")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(answers).toEqual([{ id: "s1", callId: "call-1", approve: true }]));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(opened).toBe("s1");
  });

  it("starts an automatic orchestrator only when asked", async () => {
    const started: { orchestrator: string | null }[] = [];
    mockIPC((command, args) => {
      if (command === "list_blocks" || command === "agent_skills") return [];
      if (command === "ai_providers") {
        return [
          {
            config: {
              id: "p1",
              label: "Claude",
              kind: "anthropic",
              base_url: "https://api.anthropic.com",
              model: "m",
              reads_mail: true,
              reads_calendar: true,
              reads_messages: true,
            },
            has_key: true,
          },
        ];
      }
      if (command === "start_agent_chat") {
        started.push(args as { orchestrator: string | null });
        return "o1";
      }
      return null;
    });
    setPanelMode("code");
    setCodeKind("orchestrator");
    render(() => <AgentPanel onClose={() => {}} />);
    await screen.findByRole("button", { name: "Claude" });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Automatic: start and steer sessions without asking" }),
    );
    expect(screen.getByRole("alert").textContent).toContain("Use it only on code you trust.");
    const field = screen.getByRole("textbox", { name: "Message to the agent" });
    fireEvent.input(field, { target: { value: "Refais le parseur" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(started[0]?.orchestrator).toBe("auto"));
  });
});
