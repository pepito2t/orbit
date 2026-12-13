import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noticeForAgent, noticeForCode } from "./agent-notices";
import { setPanelOpen } from "./agents";

afterEach(() => {
  clearMocks();
  vi.restoreAllMocks();
  setPanelOpen(false);
});

function posted(): unknown[] {
  const notices: unknown[] = [];
  mockIPC((command, args) => {
    if (command === "post_notification") notices.push((args as { notice: unknown }).notice);
    return true;
  });
  return notices;
}

describe("agent notifications", () => {
  it("tells about a waiting confirmation only while the agent is out of sight", async () => {
    const notices = posted();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    setPanelOpen(true);
    const confirm = {
      chat_id: "chat-1",
      kind: "confirm" as const,
      text: null,
      call: {
        id: "call-1",
        name: "create_card",
        input: '{"title":"Ship"}',
        target: null,
        before: null,
      },
      draft: null,
    };
    noticeForAgent(confirm);
    setPanelOpen(false);
    noticeForAgent(confirm);
    noticeForCode({ session_id: "s1", kind: "done", text: "Fixed" }, 42);
    await vi.waitFor(() => expect(notices).toHaveLength(2));
    expect(notices[0]).toMatchObject({
      kind: "agent.confirm",
      dedupe_key: "agent:confirm:chat-1:call-1",
      body: "Create Trello card “Ship”",
      data: { chat: "chat-1" },
    });
    expect(notices[1]).toMatchObject({
      kind: "agent.done",
      dedupe_key: "code:done:s1:42",
      data: { session: "s1" },
    });
  });
});
