import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TelegramChat, TelegramMessage } from "../bindings";
import { handleDrop } from "./drop";
import { setSidebarOpen, sidebarOpen } from "./state";
import { TelegramSidebar } from "./TelegramSidebar";
import { TelegramView } from "./TelegramView";
import {
  bumpTelegram,
  setTelegramChat,
  TYPING_LAPSE_MS,
  telegramBadge,
  updateTyping,
} from "./telegram";

afterEach(() => {
  clearMocks();
  setTelegramChat(null);
});

const NOW = Math.floor(Date.now() / 1000);

const message = (chat: number, id: number, fields: Partial<TelegramMessage>): TelegramMessage => ({
  id,
  chat,
  outgoing: false,
  sender: null,
  text: "",
  media: null,
  reply: null,
  reactions: [],
  voice: null,
  at: NOW - 60,
  ...fields,
});

const CHATS: TelegramChat[] = [
  {
    id: 7,
    name: "Ana Lima",
    last: message(7, 3, { text: "See you at 7?" }),
    unread: 2,
    muted: false,
    photo: null,
    read_outbox: 1,
    presence: { online: false, last_seen: null },
    username: "ana_lima",
  },
  {
    id: -1001,
    name: "Climbing club",
    last: message(-1001, 9, { media: "photo", sender: "Ben" }),
    unread: 0,
    muted: true,
    photo: "555",
    read_outbox: 0,
    presence: null,
  },
];

function mockTelegram(signedIn = true, pendingChat: number | null = null) {
  const calls: [string, unknown][] = [];
  const read = new Set<number>();
  mockIPC((command, args) => {
    calls.push([command, args]);
    switch (command) {
      case "telegram_status":
        return { available: true, signed_in: signedIn, unread: 2 };
      case "telegram_chats":
        // New objects each time, as from the backend.
        return structuredClone(CHATS).map((chat) =>
          read.has(chat.id ?? 0) ? { ...chat, unread: 0 } : chat,
        );
      case "telegram_mark_read":
        read.add((args as { chat: number }).chat);
        return null;
      case "telegram_messages":
        if ((args as { chat: number }).chat === pendingChat) return new Promise(() => {});
        return [
          message(7, 1, { text: "Hi!", outgoing: true }),
          message(7, 2, { media: "sticker" }),
          message(7, 3, { text: "See you at 7?" }),
        ];
      case "telegram_photo":
        return "data:image/jpeg;base64,AAAA";
      case "pick_files":
        return [{ path: "/home/me/cat.png", name: "cat.png", size: 3, keeps_metadata: false }];
      case "dropped_files":
        return (args as { paths: string[] }).paths.map((path) => ({
          path,
          name: path.split("/").pop(),
          size: 2048,
          keeps_metadata: path.endsWith(".mov"),
        }));
      case "telegram_send_file":
        return message(7, 5, { media: "photo", outgoing: true });
      case "telegram_send":
        return message(7, 4, { text: "Yes", outgoing: true });
      case "telegram_search":
        return [
          message(7, 3, { text: "See you at 7?" }),
          message(7, 0, { text: "Hi! From last year", outgoing: true, at: NOW - 400 * 86_400 }),
        ];
      default:
        return null;
    }
  });
  return calls;
}

const renderModule = () =>
  render(() => (
    <>
      <TelegramSidebar />
      <TelegramView paneIndex={0} focused={false} />
    </>
  ));

describe("TelegramView", () => {
  it("lists the chats with their last message and unread count", async () => {
    mockTelegram();
    renderModule();
    const list = await screen.findByRole("listbox", { name: "Chats" });
    expect(await within(list).findByText("Ana Lima")).toBeTruthy();
    expect(within(list).getByText("See you at 7?")).toBeTruthy();
    expect(within(list).getByText("2")).toBeTruthy();
    // Media shows as a word, never downloaded.
    expect(within(list).getByText("Photo")).toBeTruthy();
  });

  it("opens a chat, marks it read and sends a reply", async () => {
    const calls = mockTelegram();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));

    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    expect(await within(chat).findByText("Hi!")).toBeTruthy();
    expect(await within(chat).findByText("Sticker")).toBeTruthy();
    await waitFor(() => expect(calls).toContainEqual(["telegram_mark_read", { chat: 7 }]));

    const field = within(chat).getByLabelText("Message");
    fireEvent.input(field, { target: { value: "Yes" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(calls).toContainEqual(["telegram_send", { chat: 7, text: "Yes", replyTo: null }]),
    );
  });

  it("shows the other person's presence and ticks on the user's read messages", async () => {
    mockTelegram();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    expect(await within(chat).findByText("last seen recently")).toBeTruthy();
    expect(await within(chat).findByRole("img", { name: "Message read" })).toBeTruthy();
  });

  it("hands a call to the Telegram app on a person's chat, and offers none in a group", async () => {
    const calls = mockTelegram();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    fireEvent.click(within(chat).getByRole("button", { name: "Video call in Telegram" }));
    await waitFor(() =>
      expect(calls).toContainEqual(["open_chat_app", { link: { telegram_username: "ana_lima" } }]),
    );

    fireEvent.click(await screen.findByText("Climbing club"));
    const group = await screen.findByRole("region", { name: "Climbing club" });
    expect(within(group).queryByRole("button", { name: "Call in Telegram" })).toBeNull();
  });

  it("searches the chat and jumps to a result already in the thread", async () => {
    const calls = mockTelegram();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    await within(chat).findByText("Hi!");
    fireEvent.click(within(chat).getByRole("button", { name: "Search in this chat" }));
    fireEvent.input(within(chat).getByRole("searchbox", { name: "Search in this chat" }), {
      target: { value: "see" },
    });
    const results = await within(chat).findByRole("list", { name: "Search results" });
    await waitFor(() =>
      expect(calls).toContainEqual(["telegram_search", { chat: 7, query: "see" }]),
    );
    // Only the result in the thread is a button; the older one is read where it is.
    expect(within(results).getAllByRole("button")).toHaveLength(1);
    expect(within(results).getByText("Hi! From last year")).toBeTruthy();
    fireEvent.click(within(results).getByRole("button"));
    expect(within(chat).queryByRole("list", { name: "Search results" })).toBeNull();
  });

  it("sends a picked file with the composer text as its caption once the preview is confirmed", async () => {
    const calls = mockTelegram();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    fireEvent.input(within(chat).getByLabelText("Message"), { target: { value: "Look" } });
    fireEvent.click(within(chat).getByRole("button", { name: "Attach a file" }));
    const preview = await screen.findByRole("dialog", { name: "Send to Ana Lima" });
    within(preview).getByText("cat.png");
    within(preview).getByText("Look");
    within(preview).getByText(
      "Location and camera details are removed from JPEG, PNG, HEIC and WebP pictures. Videos, TIFF pictures and other files are sent as they are.",
    );
    expect(within(preview).queryByText("Keeps its location and camera details")).toBeNull();
    expect(calls.map(([command]) => command)).not.toContain("telegram_send_file");

    fireEvent.click(within(preview).getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(calls).toContainEqual([
        "telegram_send_file",
        { chat: 7, path: "/home/me/cat.png", caption: "Look" },
      ]),
    );
    await waitFor(() =>
      expect((within(chat).getByLabelText("Message") as HTMLTextAreaElement).value).toBe(""),
    );
  });

  it("previews dropped files and sends nothing until Send, nor after Cancel", async () => {
    const calls = mockTelegram();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    const field = within(chat).getByLabelText("Message");
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => field });
    handleDrop(["/home/me/trip.jpg", "/home/me/clip.mov"], 10, 10);
    Reflect.deleteProperty(document, "elementFromPoint");

    const preview = await screen.findByRole("dialog", { name: "Send to Ana Lima" });
    within(preview).getByText("trip.jpg");
    const warning = within(preview).getByText("Keeps its location and camera details");
    expect(warning.closest("li")?.textContent).toContain("clip.mov");
    expect(within(preview).getAllByText("Keeps its location and camera details")).toHaveLength(1);
    expect(within(preview).getByRole("button", { name: "Send" })).toBe(document.activeElement);
    fireEvent.click(within(preview).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.map(([command]) => command)).not.toContain("telegram_send_file");
  });

  it("shows no other chat's messages while the next one loads", async () => {
    mockTelegram(true, -1001);
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    await screen.findByText("Hi!");
    fireEvent.click(screen.getByText("Climbing club"));
    const chat = await screen.findByRole("region", { name: "Climbing club" });
    expect(within(chat).queryByText("Hi!")).toBeNull();
    expect(within(chat).getByRole("status", { name: "Loading Messages" })).toBeTruthy();
  });

  it("loads a chat once and marks it read once, however often the list reloads", async () => {
    const calls = mockTelegram();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    await screen.findByText("Hi!");
    for (let round = 0; round < 3; round += 1) {
      bumpTelegram();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const count = (name: string) => calls.filter(([command]) => command === name).length;
    expect(count("telegram_messages")).toBe(1);
    expect(count("telegram_mark_read")).toBe(1);
  });

  it("shows the sidebar button while the sidebar is hidden", async () => {
    mockTelegram();
    setSidebarOpen(false);
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    fireEvent.click(await screen.findByRole("button", { name: "Show the sidebar" }));
    expect(sidebarOpen()).toBe(true);
  });

  it("shows a chat's profile photo, else its initials", async () => {
    mockTelegram();
    const { container } = renderModule();
    const list = await screen.findByRole("listbox", { name: "Chats" });
    await waitFor(() =>
      expect(container.querySelector('img[src="data:image/jpeg;base64,AAAA"]')).toBeTruthy(),
    );
    expect(within(list).getByText("AL")).toBeTruthy();
  });

  it("says who is typing until it stops or lapses", async () => {
    mockTelegram();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    const list = screen.getByRole("listbox", { name: "Chats" });

    vi.useFakeTimers();
    try {
      updateTyping({ chat: 7, who: null, typing: true });
      expect(within(list).getByText("Ana Lima is typing…")).toBeTruthy();
      expect(within(list).queryByText("See you at 7?")).toBeNull();
      expect(within(chat).getByText("Ana Lima is typing…")).toBeTruthy();

      vi.advanceTimersByTime(TYPING_LAPSE_MS - 1000);
      updateTyping({ chat: 7, who: null, typing: true });
      vi.advanceTimersByTime(TYPING_LAPSE_MS - 1000);
      expect(within(list).getByText("Ana Lima is typing…")).toBeTruthy();
      vi.advanceTimersByTime(1000);
      expect(screen.queryByText("Ana Lima is typing…")).toBeNull();
      expect(within(list).getByText("See you at 7?")).toBeTruthy();

      updateTyping({ chat: -1001, who: "Ben", typing: true });
      expect(within(list).getByText("Ben is typing…")).toBeTruthy();
      updateTyping({ chat: -1001, who: "Ben", typing: false });
      expect(within(list).queryByText("Ben is typing…")).toBeNull();

      updateTyping({ chat: -1001, who: null, typing: true });
      expect(within(list).getByText("Someone is typing…")).toBeTruthy();
      updateTyping({ chat: -1001, who: null, typing: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers to connect Telegram when signed out", async () => {
    const calls = mockTelegram(false);
    renderModule();
    expect(await screen.findByRole("button", { name: "Connect Telegram" })).toBeTruthy();
    expect(calls.some(([command]) => command === "telegram_chats")).toBe(false);
  });
});

describe("telegramBadge", () => {
  it("counts unread messages, and hides while Telegram is on screen", () => {
    expect(telegramBadge(3, false)).toEqual({ value: 3, danger: false });
    expect(telegramBadge(3, true)).toBeNull();
    expect(telegramBadge(0, false)).toBeNull();
    expect(telegramBadge(undefined, false)).toBeNull();
  });
});
