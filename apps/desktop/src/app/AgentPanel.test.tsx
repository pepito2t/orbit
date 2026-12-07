import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { AgentPanel } from "./AgentPanel";
import { setOnScreen, setPanelChat } from "./agents";

afterEach(() => {
  clearMocks();
  setOnScreen(null);
  setPanelChat(null);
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
    const field = await screen.findByRole("textbox", { name: "Message à l'agent" });
    fireEvent.input(field, { target: { value: "Résume ce doc" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(sent[0]?.context).toEqual(["doc-1"]));

    setPanelChat(null);
    fireEvent.click(
      await screen.findByRole("button", { name: "Ne pas envoyer ce qui est à l'écran" }),
    );
    expect(screen.queryByText("Plan de lancement")).toBeNull();
  });
});
