import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { TelegramChat, TelegramMessage } from "../bindings";
import { setSidebarOpen, sidebarOpen } from "./state";
import { TelegramSidebar } from "./TelegramSidebar";
import { TelegramView } from "./TelegramView";
import { bumpTelegram, setTelegramChat, telegramBadge } from "./telegram";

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
  },
  {
    id: -1001,
    name: "Climbing club",
    last: message(-1001, 9, { media: "photo", sender: "Ben" }),
    unread: 0,
    muted: true,
  },
];

function mockTelegram(signedIn = true) {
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
        return [
          message(7, 1, { text: "Hi!", outgoing: true }),
          message(7, 2, { media: "sticker" }),
          message(7, 3, { text: "See you at 7?" }),
        ];
      case "telegram_send":
        return message(7, 4, { text: "Yes", outgoing: true });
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
    expect(within(chat).getByText("Sticker")).toBeTruthy();
    await waitFor(() => expect(calls).toContainEqual(["telegram_mark_read", { chat: 7 }]));

    const field = within(chat).getByLabelText("Message");
    fireEvent.input(field, { target: { value: "Yes" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(calls).toContainEqual(["telegram_send", { chat: 7, text: "Yes" }]));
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
