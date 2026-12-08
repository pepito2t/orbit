import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { AgentComposer, type AgentMessage } from "./AgentComposer";

afterEach(() => clearMocks());

describe("AgentComposer", () => {
  it("references a block with @, attaches a skill with / and sends both", async () => {
    mockIPC((command) => {
      if (command === "agent_skills") return [{ name: "hebdo", instructions: "Format court." }];
      if (command === "search_blocks") {
        return [
          {
            id: "d1",
            kind: "doc",
            title: "Budget 2027",
            created_at: "",
            updated_at: "",
            archived_at: null,
            done_at: null,
          },
        ];
      }
      return null;
    });
    const sent: AgentMessage[] = [];
    render(() => (
      <AgentComposer
        placeholder="Sur quoi on travaille ?"
        onSend={async (message) => {
          sent.push(message);
          return true;
        }}
      />
    ));
    const field = screen.getByRole("textbox", {
      name: "Message to the agent",
    }) as HTMLTextAreaElement;

    const type = (value: string) => {
      field.value = value;
      field.setSelectionRange(value.length, value.length);
      fireEvent.input(field);
    };
    type("/heb");
    await screen.findByRole("option", { name: /hebdo/ });
    fireEvent.keyDown(field, { key: "Enter" });

    type("Résume @Bud");
    await screen.findByRole("option", { name: /Budget 2027/ });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(field.value).toBe("Résume ");

    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(sent).toEqual([
        { text: "Résume", context: ["d1"], files: [], skill: "hebdo", providerId: null },
      ]),
    );
    expect(field.value).toBe("");
  });
});
