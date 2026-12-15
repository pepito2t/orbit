import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { handleDrop } from "./drop";
import { openExternal } from "./links";
import { ChatPane } from "./MessageThread";
import type { ThreadMessage } from "./messaging";
import { toast } from "./state";
import { startRecording } from "./voice-recorder";

vi.mock("./links", () => ({ openExternal: vi.fn() }));
vi.mock("./voice-recorder", async (actual) => ({
  ...(await actual<typeof import("./voice-recorder")>()),
  startRecording: vi.fn(),
}));

// Noon today: "now minus ten minutes" would be yesterday just after midnight.
const NOW = Math.floor(new Date().setHours(12, 0, 0, 0) / 1000);
const message = (id: number, fields: Partial<ThreadMessage> = {}): ThreadMessage => ({
  id,
  outgoing: false,
  sender: "Lea",
  text: `Message ${id}`,
  media: null,
  at: NOW - 600 + id,
  ...fields,
});

function renderPane(
  messages: ThreadMessage[],
  group = true,
  handlers: {
    onSend?: (text: string, replyTo: string | number | null) => Promise<unknown>;
    onReact?: (message: ThreadMessage, emoji: string) => Promise<unknown>;
    onSearch?: (query: string) => Promise<readonly ThreadMessage[]>;
    onSendVoice?: (pcm: string) => Promise<unknown>;
    /** Sends to the chat it is called for, as the views do. */
    sendFileTo?: (chat: string) => (path: string, caption: string) => Promise<unknown>;
    fetchMedia?: (message: ThreadMessage) => Promise<string>;
  } = {},
) {
  const [list, setList] = createSignal(messages);
  const [chat, setChat] = createSignal("chat:1");
  render(() => (
    <ChatPane
      chatKey={chat()}
      name="Crag"
      avatar={<span />}
      typing={null}
      group={group}
      messages={list()}
      error={null}
      empty="Nothing yet"
      attachLabel="Attach a file"
      onSend={handlers.onSend ?? (async () => null)}
      onSendFile={(handlers.sendFileTo ?? (() => async () => null))(chat())}
      onSendVoice={handlers.onSendVoice ?? (async () => null)}
      onReact={handlers.onReact ?? (async () => null)}
      onSearch={handlers.onSearch ?? (async () => [])}
      loadMedia={() => new Promise(() => {})}
      fetchMedia={handlers.fetchMedia}
    />
  ));
  return { setList, setChat };
}

/** jsdom lays nothing out: give the thread a size and a scroll position. */
function scrollThread(top: number) {
  const scroller = document.querySelector(".overflow-y-auto") as HTMLElement;
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 2000 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
  scroller.scrollTop = top;
  fireEvent.scroll(scroller);
  return scroller;
}

describe("ChatPane", () => {
  it("puts my messages on the right, tinted, and names a group sender once per run", () => {
    renderPane([
      message(1),
      message(2),
      message(3, { outgoing: true, sender: null, text: "Mine" }),
    ]);
    const mine = screen.getByText("Mine").closest("[title]") as HTMLElement;
    const theirs = screen.getByText("Message 1").closest("[title]") as HTMLElement;
    expect(mine.dataset.mine).toBe("");
    expect(mine.classList.contains("bg-accent")).toBe(true);
    expect(theirs.dataset.mine).toBeUndefined();
    expect(mine.closest(".justify-end")).not.toBeNull();
    expect(theirs.closest(".justify-end")).toBeNull();
    expect(screen.getAllByText("Lea", { selector: "span" })).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Today" })).toBeTruthy();
    // Under the group's name: who wrote lately.
    expect(screen.getByText("Lea", { selector: "header p" })).toBeTruthy();
  });

  it("opens a link in the text and the preview card in the system browser", () => {
    renderPane([
      message(1, {
        text: "Look www.crag.test/a.",
        preview: {
          url: "https://crag.test/a",
          title: "Crag",
          description: "A crag",
          thumbnail: "AQID",
        },
      }),
    ]);
    fireEvent.click(screen.getByRole("link", { name: "www.crag.test/a" }));
    expect(openExternal).toHaveBeenLastCalledWith("https://www.crag.test/a");
    const card = screen.getByRole("link", { name: /Crag/ });
    expect(screen.getByText("A crag")).toBeTruthy();
    expect(card.querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,AQID");
    fireEvent.click(card);
    expect(openExternal).toHaveBeenLastCalledWith("https://crag.test/a");
  });

  it("offers a jump to the latest messages when scrolled up, counting the new ones", async () => {
    const { setList } = renderPane([message(1), message(2)]);
    expect(screen.queryByRole("button", { name: "Jump to the latest messages" })).toBeNull();

    const scroller = scrollThread(100);
    const jump = await screen.findByRole("button", { name: "Jump to the latest messages" });
    setList([message(1), message(2), message(3), message(4)]);
    expect(within(jump).getByText("2")).toBeTruthy();

    fireEvent.click(jump);
    expect(scroller.scrollTop).toBe(2000);
    expect(screen.queryByRole("button", { name: "Jump to the latest messages" })).toBeNull();
  });

  it("stays on the latest message when the thread shrinks under a growing composer", () => {
    let resized = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    renderPane([message(1), message(2)]);
    vi.unstubAllGlobals();
    const scroller = scrollThread(1500);
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 400 });
    resized();
    expect(scroller.scrollTop).toBe(2000);
  });

  it("keeps each bubble in place when the list reloads or grows, so a selection survives", () => {
    const { setList } = renderPane([message(1), message(2)]);
    const bubble = screen.getByText("Message 1");
    const day = screen.getByRole("heading", { name: "Today" });
    setList([message(1), message(2)]);
    setList([message(1), message(2), message(3)]);
    expect(screen.getByText("Message 1")).toBe(bubble);
    expect(screen.getByRole("heading", { name: "Today" })).toBe(day);
    expect(screen.getByText("Message 3")).toBeTruthy();
  });

  it("answers a message as a reply, cancelled with Escape", async () => {
    const onSend = vi.fn(async () => null);
    renderPane([message(1, { text: "Crag on Saturday?" })], false, { onSend });
    const field = screen.getByLabelText("Message") as HTMLTextAreaElement;

    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(screen.getByText("Replying to Lea")).toBeTruthy();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByText("Replying to Lea")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    fireEvent.input(field, { target: { value: "Yes!" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("Yes!", 1));
    await waitFor(() => expect(screen.queryByText("Replying to Lea")).toBeNull());
  });

  it("shows the quoted message above a reply, named after its sender", () => {
    renderPane([
      message(1, { sender: "Tomas", text: "Who drives?" }),
      message(2, { reply: { id: 1, mine: false, text: "Who drives?" }, text: "Me" }),
      message(3, { reply: { id: 9, mine: true, text: "Gone from here" }, text: "Right" }),
    ]);
    const reply = screen.getByText("Me").closest("[title]") as HTMLElement;
    const quote = within(reply).getByRole("button");
    expect(quote.textContent).toBe("Tomas: Who drives?");
    expect((quote as HTMLButtonElement).disabled).toBe(false);
    const unloaded = within(screen.getByText("Right").closest("[title]") as HTMLElement);
    expect(unloaded.getByRole("button").textContent).toBe("You: Gone from here");
    expect((unloaded.getByRole("button") as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows reactions and takes the user's own back on a click", () => {
    const onReact = vi.fn(async (_message: ThreadMessage, _emoji: string) => null);
    renderPane(
      [
        message(1, {
          reactions: [
            { emoji: "👍", count: 2, mine: true },
            { emoji: "😂", count: 1, mine: false },
          ],
        }),
      ],
      true,
      { onReact },
    );
    const mine = screen.getByRole("button", { pressed: true });
    expect(mine.textContent).toBe("👍2");
    fireEvent.click(mine);
    fireEvent.click(screen.getByRole("button", { pressed: false, name: /😂/ }));
    expect(onReact.mock.calls.map(([, emoji]) => emoji)).toEqual(["", "😂"]);
  });

  it("keeps a draft per chat", () => {
    const { setChat } = renderPane([message(1)]);
    const field = screen.getByLabelText("Message") as HTMLTextAreaElement;
    fireEvent.input(field, { target: { value: "Half a thought" } });
    setChat("chat:2");
    expect(field.value).toBe("");
    setChat("chat:1");
    expect(field.value).toBe("Half a thought");
  });

  it("says when a search fails, and the chat stays usable", async () => {
    renderPane([message(1)], false, {
      onSearch: async () =>
        Promise.reject({ kind: "Invalid", message: "Couldn't search the chat." }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Search in this chat" }));
    fireEvent.input(screen.getByRole("searchbox", { name: "Search in this chat" }), {
      target: { value: "crag" },
    });
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't search the chat.");
    expect(screen.getByText("Message 1")).toBeTruthy();
  });

  it("records a voice message, shows its live waveform, and sends what was heard", async () => {
    const onSendVoice = vi.fn(async () => null);
    vi.mocked(startRecording).mockImplementation(async (onLevel) => {
      onLevel(0.5);
      return { stop: () => new Int16Array([1, -1]), cancel: vi.fn() };
    });
    renderPane([message(1)], false, { onSendVoice });

    fireEvent.click(screen.getByRole("button", { name: "Record a voice message" }));
    const bar = await screen.findByRole("group", { name: "Recording" });
    expect(within(bar).getByText("0:00")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    fireEvent.click(within(bar).getByRole("button", { name: "Send the voice message" }));
    await waitFor(() => expect(onSendVoice).toHaveBeenCalledWith(btoa("\u0001\u0000\u00ff\u00ff")));
    expect(screen.queryByRole("group", { name: "Recording" })).toBeNull();
  });

  it("drops a recording without sending it", async () => {
    const onSendVoice = vi.fn(async () => null);
    const cancel = vi.fn();
    vi.mocked(startRecording).mockResolvedValue({ stop: () => new Int16Array(), cancel });
    renderPane([message(1)], false, { onSendVoice });

    fireEvent.click(screen.getByRole("button", { name: "Record a voice message" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete the recording" }));
    expect(cancel).toHaveBeenCalled();
    expect(onSendVoice).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("drops a recording when another chat opens", async () => {
    const onSendVoice = vi.fn(async () => null);
    const cancel = vi.fn();
    vi.mocked(startRecording).mockResolvedValue({ stop: () => new Int16Array(), cancel });
    const { setChat } = renderPane([message(1)], false, { onSendVoice });

    fireEvent.click(screen.getByRole("button", { name: "Record a voice message" }));
    await screen.findByRole("group", { name: "Recording" });
    setChat("chat:2");
    expect(cancel).toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Recording" })).toBeNull();
    expect(onSendVoice).not.toHaveBeenCalled();
  });

  it("tells how to allow the microphone when macOS refuses it", async () => {
    vi.mocked(startRecording).mockRejectedValue(new DOMException("denied", "NotAllowedError"));
    renderPane([message(1)], false);

    fireEvent.click(screen.getByRole("button", { name: "Record a voice message" }));
    await waitFor(() => expect(toast()?.message).toMatch(/Allow it in System Settings/));
    expect(screen.queryByRole("group", { name: "Recording" })).toBeNull();
  });

  it("downloads a media from the button beside its bubble, and says when it can't", async () => {
    mockIPC((command) => (command === "message_media_download" ? "Crag.jpg" : null));
    const fetchMedia = vi
      .fn<(message: ThreadMessage) => Promise<string>>()
      .mockResolvedValueOnce("telegram-1-1")
      .mockRejectedValueOnce({ kind: "invalid", message: "Telegram unreachable." });
    renderPane(
      [
        message(1, { media: "photo", file: { name: null, size: 10 } }),
        message(2),
        message(3, { media: "location" }),
      ],
      true,
      { fetchMedia },
    );
    // Only the photo has something to save.
    const button = screen.getByRole("button", { name: "Download" });
    fireEvent.click(button);
    await waitFor(() => expect(toast()?.message).toBe("Saved to Downloads: Crag.jpg"));
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(toast()?.message).toBe("Telegram unreachable."));
    clearMocks();
  });

  it("sends every dropped file to the chat it was dropped on, keeping what is typed since", async () => {
    mockIPC((command, args) =>
      command === "dropped_files"
        ? (args as { paths: string[] }).paths.map((path) => ({
            path,
            name: path.slice(1),
            size: 3,
            keeps_metadata: false,
          }))
        : null,
    );
    const sent: string[][] = [];
    let finishFirst = () => {};
    const { setChat } = renderPane([message(1)], true, {
      sendFileTo: (chat) => (path, caption) => {
        sent.push([chat, path, caption]);
        return sent.length > 1
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              finishFirst = resolve;
            });
      },
    });
    const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    fireEvent.input(field(), { target: { value: "Summit" } });
    const pane = screen.getByRole("region", { name: "Crag" });
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => pane });
    handleDrop(["/a.jpg", "/b.pdf", "/c.zip"], 1, 1);
    Reflect.deleteProperty(document, "elementFromPoint");
    const preview = await screen.findByRole("dialog", { name: "Send to Crag" });
    fireEvent.click(within(preview).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(1));

    fireEvent.input(field(), { target: { value: "Summit, and more" } });
    setChat("chat:other");
    fireEvent.input(field(), { target: { value: "Elsewhere" } });
    finishFirst();
    await waitFor(() =>
      expect(sent).toEqual([
        ["chat:1", "/a.jpg", "Summit"],
        ["chat:1", "/b.pdf", ""],
        ["chat:1", "/c.zip", ""],
      ]),
    );
    expect(field().value).toBe("Elsewhere");
    setChat("chat:1");
    expect(field().value).toBe(", and more");
    clearMocks();
  });
});
