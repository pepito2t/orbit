import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { AgentPanel } from "./AgentPanel";
import { setOnScreen, setPanelChat } from "./agents";
import { setCodeKind, setPanelCode, setPanelMode } from "./code";

afterEach(() => {
  clearMocks();
  setOnScreen(null);
  setPanelChat(null);
  setPanelMode("chat");
  setCodeKind("agent");
  setPanelCode(null);
});

describe("AgentPanel", () => {
  it("sends what is on screen with the message, unless the user removes it", async () => {
    const sent: { context: string[] }[] = [];
    mockIPC((command, args) => {
      if (command === "list_blocks") return [];
      if (command === "agent_skills") return [];
      if (command === "ai_providers") {
        return [
          {
            config: {
              id: "p1",
              label: "Claude",
              kind: "anthropic",
              base_url: "https://api.anthropic.com",
              model: "m",
              reads_mail: false,
              reads_calendar: false,
            },
            has_key: true,
          },
        ];
      }
      if (command === "start_agent_chat") {
        sent.push(args as { context: string[] });
        return "c1";
      }
      if (command === "agent_chat") {
        return {
          id: "c1",
          title: "t",
          provider: "Claude",
          model: "m",
          entries: [],
          running: false,
          pending: [],
        };
      }
      return null;
    });
    setOnScreen({ id: "doc-1", title: "Plan de lancement", kind: "doc" });
    render(() => <AgentPanel onClose={() => {}} />);
    expect(await screen.findByText("Plan de lancement")).toBeTruthy();

    await screen.findByRole("button", { name: "Claude" });
    const field = await screen.findByRole("textbox", { name: "Message to the agent" });
    fireEvent.input(field, { target: { value: "Résume ce doc" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(sent[0]?.context).toEqual(["doc-1"]));

    setPanelChat(null);
    fireEvent.click(await screen.findByRole("button", { name: "Don't send what's on screen" }));
    expect(screen.queryByText("Plan de lancement")).toBeNull();
  });

  it("in Code mode, never sends what is on screen and starts a session with the chosen options", async () => {
    const started: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "list_blocks") return [];
      if (command === "git_repos") return [{ path: "/Users/me/Code/orbit", name: "orbit" }];
      if (command === "code_agents") {
        return [
          { agent: "claude", path: "/opt/homebrew/bin/claude", custom: null },
          { agent: "codex", path: null, custom: null },
          { agent: "opencode", path: "/opt/homebrew/bin/opencode", custom: null },
        ];
      }
      if (command === "start_code_session") {
        started.push(args);
        return "s1";
      }
      return null;
    });
    setOnScreen({ id: "mail-1", title: "Salaire de Camille", kind: "mail_thread" });
    render(() => <AgentPanel onClose={() => {}} />);
    expect(await screen.findByText("Salaire de Camille")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Code" }));
    await waitFor(() => expect(screen.queryByText("Salaire de Camille")).toBeNull());
    const agent = await screen.findByRole("combobox", { name: "Coding agent" });
    const names = [...agent.querySelectorAll("option")].map((option) => option.textContent);
    expect(names).toEqual(["Claude Code", "opencode"]);

    fireEvent.change(screen.getByRole("combobox", { name: "Permissions" }), {
      target: { value: "auto" },
    });
    expect(
      await screen.findByText("The agent edits files and runs commands without asking."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "In a separate copy (its own branch)" }));
    const field = screen.getByRole("textbox", { name: "Message to the coding agent" });
    fireEvent.input(field, { target: { value: "Corrige le parseur" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(started).toEqual([
        {
          repo: "/Users/me/Code/orbit",
          agent: "claude",
          mode: "auto",
          worktree: true,
          prompt: "Corrige le parseur",
        },
      ]),
    );
  });
});
