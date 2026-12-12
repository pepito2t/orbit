import { render, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { panelChat, panelOpen, setPanelChat, setPanelOpen } from "./agents";
import { BlockView, wordCount } from "./BlockView";
import { panelCode, panelMode, setPanelCode, setPanelMode } from "./code";
import { initialLayout, navigate } from "./layout";
import { activeRoute, updateLayout } from "./state";

afterEach(() => {
  clearMocks();
  setPanelOpen(false);
  setPanelChat(null);
  setPanelCode(null);
  setPanelMode("chat");
  updateLayout(() => initialLayout());
});

const summary = (id: string, kind: string) => ({
  block: { id, kind, title: "t", created_at: "", updated_at: "", archived_at: null, done_at: null },
  status: null,
  priority: null,
  due: null,
  remind_at: null,
  tags: [],
  assignees: [],
  favorite: false,
  in_vault: false,
});

describe("BlockView", () => {
  it("opens a chat in the agent panel and leaves the pane where it was", async () => {
    mockIPC((command) => (command === "block_summaries" ? [summary("c1", "agent_chat")] : null));
    updateLayout((current) =>
      navigate(navigate(current, { type: "module", module: "docs" }), {
        type: "block",
        id: "c1",
      }),
    );
    render(() => <BlockView id="c1" paneIndex={0} focused={false} />);
    await waitFor(() => expect(panelChat()).toBe("c1"));
    expect(panelOpen()).toBe(true);
    expect(activeRoute()).toEqual({ type: "module", module: "docs" });
  });

  it("opens a coding session in the panel's Code mode", async () => {
    mockIPC((command) => (command === "block_summaries" ? [summary("s1", "code_session")] : null));
    render(() => <BlockView id="s1" paneIndex={0} focused={false} />);
    await waitFor(() => expect(panelCode()).toBe("s1"));
    expect(panelMode()).toBe("code");
    expect(panelOpen()).toBe(true);
  });
});

describe("wordCount", () => {
  it("counts the words a reader sees, not link targets or Markdown marks", () => {
    expect(wordCount("## Risks\n\n- **Support load**: two [Priya Shah](orbit://block/1).")).toBe(6);
    expect(wordCount("")).toBe(0);
    expect(wordCount("- [ ] —")).toBe(0);
  });
});
