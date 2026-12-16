import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WhatsAppChat, WhatsAppMessage, WhatsAppOlder } from "../bindings";
import { toast, undoLast } from "./state";
import { TYPING_LAPSE_MS } from "./telegram";
import { WhatsAppSidebar } from "./WhatsAppSidebar";
import { WhatsAppView } from "./WhatsAppView";
import {
  bumpWhatsApp,
  setWhatsAppChat,
  updateWhatsAppTyping,
  useWhatsAppStatus,
  whatsappBadge,
} from "./whatsapp";

afterEach(() => {
  clearMocks();
  setWhatsAppChat(null);
});

const NOW = Math.floor(Date.now() / 1000);
const ANA = "33600000001@s.whatsapp.net";
const CLUB = "120363000000001@g.us";

const message = (chat: string, id: string, fields: Partial<WhatsAppMessage>): WhatsAppMessage => ({
  id,
  chat,
  outgoing: false,
  sender: null,
  text: "",
  media: null,
  preview: null,
  reply: null,
  reactions: [],
  thumbnail: null,
  status: null,
  voice: null,
  at: NOW - 60,
  ...fields,
});

const CHATS: WhatsAppChat[] = [
  {
    id: ANA,
    name: "Ana Lima",
    group: false,
    last: message(ANA, "a3", { text: "See you at 7?" }),
    unread: 2,
    muted: false,
    archived: false,
  },
  {
    id: CLUB,
    name: "Climbing club",
    group: true,
    last: message(CLUB, "c9", { media: "photo", sender: "Ben" }),
    unread: 0,
    muted: true,
    archived: false,
  },
];

function mockWhatsApp({
  signedIn = true,
  messages = true,
  older = [] as WhatsAppOlder[],
  pendingChat = null as string | null,
  pendingOlderChat = null as string | null,
  latest = null as WhatsAppMessage[] | null,
  archived = [] as WhatsAppChat[],
  offline = false,
} = {}) {
  const calls: [string, unknown][] = [];
  const read = new Set<string>();
  mockIPC(
    (command, args) => {
      calls.push([command, args]);
      switch (command) {
        case "whatsapp_status":
          return { signed_in: signedIn, pairing: null, unread: 2 };
        case "whatsapp_chats":
          return structuredClone([...CHATS, ...archived]).map((chat) =>
            read.has(chat.id) ? { ...chat, unread: 0 } : chat,
          );
        case "whatsapp_archive":
          if (offline) throw new Error("offline");
          return null;
        case "whatsapp_mark_read":
          read.add((args as { chat: string }).chat);
          return null;
        case "whatsapp_messages":
          if ((args as { chat: string }).chat === pendingChat) return new Promise(() => {});
          if (latest) return [...latest];
          return messages
            ? [
                message(ANA, "a1", { text: "Hi!", outgoing: true, status: "delivered" }),
                message(ANA, "a2", { media: "voice" }),
                message(ANA, "a3", { text: "See you at 7?" }),
              ]
            : [];
        case "whatsapp_older":
          if ((args as { chat: string }).chat === pendingOlderChat) return new Promise(() => {});
          return older.shift() ?? { messages: [], end: "start" };
        case "whatsapp_photo":
          return (args as { chat: string }).chat === ANA ? null : "data:image/jpeg;base64,AAAA";
        case "whatsapp_send":
          return message(ANA, "a4", { text: "Yes", outgoing: true });
        case "pick_files":
          return [
            { path: "/tmp/summit.jpg", name: "summit.jpg", size: 3, keeps_metadata: false },
            { path: "/tmp/plan.pdf", name: "plan.pdf", size: 5, keeps_metadata: false },
          ];
        case "whatsapp_send_file":
          return message(ANA, "a5", { media: "photo", outgoing: true });
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
  return calls;
}

const renderModule = () =>
  render(() => (
    <>
      <WhatsAppSidebar />
      <WhatsAppView paneIndex={0} focused={false} />
    </>
  ));

describe("WhatsAppView", () => {
  it("lists the chats with their last message, unread count and photo", async () => {
    mockWhatsApp();
    const { container } = renderModule();
    const list = await screen.findByRole("listbox", { name: "Chats" });
    expect(await within(list).findByText("Ana Lima")).toBeTruthy();
    expect(within(list).getByText("See you at 7?")).toBeTruthy();
    expect(within(list).getByText("2")).toBeTruthy();
    expect(within(list).getByText("Photo")).toBeTruthy();
    await waitFor(() =>
      expect(container.querySelector('img[src="data:image/jpeg;base64,AAAA"]')).toBeTruthy(),
    );
    expect(within(list).getByText("AL")).toBeTruthy();
  });

  it("opens a chat, follows it, marks it read and sends a reply", async () => {
    const calls = mockWhatsApp();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));

    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    expect(await within(chat).findByText("Hi!")).toBeTruthy();
    expect(within(chat).getByText("Voice message")).toBeTruthy();
    await waitFor(() => expect(calls).toContainEqual(["whatsapp_mark_read", { chat: ANA }]));
    expect(calls.some(([command]) => command === "whatsapp_watch")).toBe(true);

    const field = within(chat).getByLabelText("Message");
    fireEvent.input(field, { target: { value: "Yes" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() =>
      expect(calls).toContainEqual(["whatsapp_send", { chat: ANA, text: "Yes", replyTo: null }]),
    );
  });

  it("hands a call to the WhatsApp app by phone number, and offers none in a group", async () => {
    const calls = mockWhatsApp();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    fireEvent.click(within(chat).getByRole("button", { name: "Call in WhatsApp" }));
    await waitFor(() =>
      expect(calls).toContainEqual(["open_chat_app", { link: { whatsapp_phone: "33600000001" } }]),
    );

    fireEvent.click(await screen.findByText("Climbing club"));
    const group = await screen.findByRole("region", { name: "Climbing club" });
    expect(within(group).queryByRole("button", { name: "Call in WhatsApp" })).toBeNull();
  });

  it("sends picked files, the composer's text as the first one's caption", async () => {
    const calls = mockWhatsApp();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    const field = within(chat).getByLabelText("Message") as HTMLTextAreaElement;
    fireEvent.input(field, { target: { value: "Summit!" } });

    fireEvent.click(within(chat).getByRole("button", { name: "Send a photo or file" }));
    const preview = await screen.findByRole("dialog", { name: "Send to Ana Lima" });
    within(preview).getByText("summit.jpg");
    within(preview).getByText("plan.pdf");
    fireEvent.click(within(preview).getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(calls.filter(([command]) => command === "whatsapp_send_file")).toEqual([
        ["whatsapp_send_file", { chat: ANA, path: "/tmp/summit.jpg", caption: "Summit!" }],
        ["whatsapp_send_file", { chat: ANA, path: "/tmp/plan.pdf", caption: "" }],
      ]),
    );
    expect(field.value).toBe("");
  });

  it("sends nothing when the file preview is cancelled", async () => {
    const calls = mockWhatsApp();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    fireEvent.click(within(chat).getByRole("button", { name: "Send a photo or file" }));
    const preview = await screen.findByRole("dialog", { name: "Send to Ana Lima" });
    fireEvent.keyDown(preview, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.map(([command]) => command)).not.toContain("whatsapp_send_file");
  });

  it("loads a chat once however often the list reloads", async () => {
    const calls = mockWhatsApp();
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    await screen.findByText("Hi!");
    for (let round = 0; round < 3; round += 1) {
      bumpWhatsApp();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const count = (name: string) => calls.filter(([command]) => command === name).length;
    expect(count("whatsapp_messages")).toBe(1);
    expect(count("whatsapp_mark_read")).toBe(1);
  });

  it("shows no other chat's messages while the next one loads", async () => {
    mockWhatsApp({ pendingChat: CLUB });
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    await screen.findByText("Hi!");
    fireEvent.click(screen.getByText("Climbing club"));
    const chat = await screen.findByRole("region", { name: "Climbing club" });
    expect(within(chat).queryByText("Hi!")).toBeNull();
    expect(within(chat).getByRole("status", { name: "Loading Messages" })).toBeTruthy();
  });

  it("says when no message is on this computer yet", async () => {
    mockWhatsApp({ messages: false });
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    expect(await screen.findByText("No messages on this computer yet.")).toBeTruthy();
  });

  it("loads older messages above when scrolled to the top, until the start", async () => {
    const calls = mockWhatsApp({
      older: [
        { messages: [message(ANA, "a0", { text: "Last week", at: NOW - 7 * 86400 })], end: null },
      ],
    });
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    await within(chat).findByText("Hi!");
    const scroller = chat.querySelector(".overflow-y-auto") as HTMLElement;

    fireEvent.scroll(scroller);
    const oldest = await within(chat).findByText("Last week");
    expect(calls).toContainEqual(["whatsapp_older", { chat: ANA, before: "a1" }]);
    expect(
      oldest.compareDocumentPosition(within(chat).getByText("Hi!")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.scroll(scroller);
    expect(await within(chat).findByText("Start of the conversation")).toBeTruthy();
    expect(calls).toContainEqual(["whatsapp_older", { chat: ANA, before: "a0" }]);
    fireEvent.scroll(scroller);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls.filter(([command]) => command === "whatsapp_older")).toHaveLength(2);
  });

  it("leaves a slow fetch of older messages behind when switching chats", async () => {
    const calls = mockWhatsApp({ pendingOlderChat: ANA });
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const ana = await screen.findByRole("region", { name: "Ana Lima" });
    fireEvent.click(await within(ana).findByRole("button", { name: "Load older messages" }));
    expect(await within(ana).findByText("Loading older messages…")).toBeTruthy();

    fireEvent.click(screen.getByText("Climbing club"));
    const club = await screen.findByRole("region", { name: "Climbing club" });
    expect(within(club).queryByText("Loading older messages…")).toBeNull();
    fireEvent.click(await within(club).findByRole("button", { name: "Load older messages" }));
    await waitFor(() =>
      expect(calls).toContainEqual(["whatsapp_older", { chat: CLUB, before: "a1" }]),
    );
  });

  it("shows the other person's presence once WhatsApp tells it, and the delivery ticks", async () => {
    mockWhatsApp();
    const Events = () => {
      useWhatsAppStatus();
      return null;
    };
    const events = render(() => <Events />);
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    expect(await within(chat).findByRole("img", { name: "Message delivered" })).toBeTruthy();
    await emit("orbit://whatsapp/presence", {
      chat: ANA,
      presence: { online: true, last_seen: null },
    });
    expect(await within(chat).findByText("online")).toBeTruthy();
    events.unmount();
  });

  it("keeps the messages that leave the latest window once older ones are shown", async () => {
    const latest = [
      message(ANA, "a1", { text: "Hi!", at: NOW - 300 }),
      message(ANA, "a2", { text: "How are you?", at: NOW - 200 }),
    ];
    mockWhatsApp({
      latest,
      older: [
        { messages: [message(ANA, "a0", { text: "Last week", at: NOW - 7 * 86400 })], end: null },
      ],
    });
    const Events = () => {
      useWhatsAppStatus();
      return null;
    };
    const events = render(() => <Events />);
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    fireEvent.click(await within(chat).findByRole("button", { name: "Load older messages" }));
    await within(chat).findByText("Last week");

    latest.shift();
    latest.push(message(ANA, "a3", { text: "Ping", at: NOW - 100 }));
    await emit("orbit://whatsapp", ANA);
    await within(chat).findByText("Ping");
    const texts = ["Last week", "Hi!", "How are you?", "Ping"].map((text) =>
      within(chat).getByText(text),
    );
    texts.slice(1).forEach((node, index) => {
      expect(
        (texts[index] as HTMLElement).compareDocumentPosition(node) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });
    events.unmount();
  });

  it("says the phone must be online when it doesn't answer, and asks again on a click", async () => {
    const calls = mockWhatsApp({ older: [{ messages: [], end: "offline" }] });
    renderModule();
    fireEvent.click(await screen.findByText("Ana Lima"));
    const chat = await screen.findByRole("region", { name: "Ana Lima" });
    fireEvent.click(await within(chat).findByRole("button", { name: "Load older messages" }));
    expect(
      await within(chat).findByText("Your phone needs to be online to fetch older messages."),
    ).toBeTruthy();

    fireEvent.click(within(chat).getByRole("button", { name: "Load older messages" }));
    expect(await within(chat).findByText("Start of the conversation")).toBeTruthy();
    expect(calls.filter(([command]) => command === "whatsapp_older")).toHaveLength(2);
  });

  it("says who is typing until it stops or lapses", async () => {
    mockWhatsApp();
    renderModule();
    const list = await screen.findByRole("listbox", { name: "Chats" });
    await within(list).findByText("Ana Lima");

    vi.useFakeTimers();
    try {
      updateWhatsAppTyping({ chat: ANA, who: null, typing: true });
      expect(within(list).getByText("Ana Lima is typing…")).toBeTruthy();
      vi.advanceTimersByTime(TYPING_LAPSE_MS);
      expect(within(list).queryByText("Ana Lima is typing…")).toBeNull();

      updateWhatsAppTyping({ chat: CLUB, who: "Ben", typing: true });
      expect(within(list).getByText("Ben is typing…")).toBeTruthy();
      updateWhatsAppTyping({ chat: CLUB, who: null, typing: true });
      expect(within(list).getByText("Someone is typing…")).toBeTruthy();
      updateWhatsAppTyping({ chat: CLUB, who: null, typing: false });
      expect(within(list).queryByText("Someone is typing…")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  const OLD_TRIP: WhatsAppChat = {
    id: "120363000000000002@g.us",
    name: "Old trip",
    group: true,
    last: message("120363000000000002@g.us", "t1", { text: "Last photos" }),
    unread: 3,
    muted: false,
    archived: true,
  };
  const names = () => within(screen.getByRole("listbox", { name: "Chats" }));

  it("has no Archived row when nothing is archived", async () => {
    mockWhatsApp();
    renderModule();
    await screen.findByText("Ana Lima");
    expect(screen.queryByRole("button", { name: /Archived/ })).toBeNull();
  });

  it("keeps archived chats behind a row that opens them and leads back", async () => {
    const landlord = { ...OLD_TRIP, id: "33600000007@s.whatsapp.net", name: "Max", unread: 0 };
    mockWhatsApp({ archived: [OLD_TRIP, landlord] });
    renderModule();
    await screen.findByText("Ana Lima");
    expect(names().queryByText("Old trip")).toBeNull();

    // One archived chat with unread messages, however many it has.
    fireEvent.click(screen.getByRole("button", { name: "Archived, unread chats: 1" }));
    expect(names().queryByText("Ana Lima")).toBeNull();
    expect(names().getByText("Max")).toBeTruthy();
    fireEvent.click(names().getByText("Old trip"));
    expect(await screen.findByRole("region", { name: "Old trip" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back to all chats" }));
    expect(names().getByText("Ana Lima")).toBeTruthy();
    expect(names().queryByText("Old trip")).toBeNull();
  });

  it("finds archived chats when searching, under their own heading", async () => {
    mockWhatsApp({ archived: [OLD_TRIP] });
    renderModule();
    await screen.findByText("Ana Lima");
    const search = screen.getByRole("searchbox", { name: "Search chats" });
    fireEvent.input(search, { target: { value: "l" } });
    expect(names().getByText("Ana Lima")).toBeTruthy();
    expect(names().getByText("Old trip")).toBeTruthy();
    expect(names().getByText("Archived")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Archived/ })).toBeNull();

    fireEvent.input(search, { target: { value: "ana" } });
    expect(names().queryByText("Archived")).toBeNull();
  });

  const pick = async (item: string) => {
    const entry = await screen.findByRole("menuitem", { name: item });
    fireEvent.pointerDown(entry, { button: 0 });
    fireEvent.pointerUp(entry, { button: 0 });
    fireEvent.click(entry);
  };

  it("archives a chat from its right-click menu, with undo", async () => {
    const calls = mockWhatsApp();
    renderModule();
    fireEvent.contextMenu(await screen.findByText("Climbing club"));
    await pick("Archive");
    await waitFor(() =>
      expect(calls).toContainEqual(["whatsapp_archive", { chat: CLUB, archived: true }]),
    );
    await waitFor(() => expect(toast()?.message).toBe("Chat archived"));
    await undoLast();
    expect(calls).toContainEqual(["whatsapp_archive", { chat: CLUB, archived: false }]);
  });

  it("brings an archived chat back, and says when WhatsApp can't be reached", async () => {
    const calls = mockWhatsApp({ archived: [OLD_TRIP], offline: true });
    renderModule();
    fireEvent.click(await screen.findByRole("button", { name: /Archived/ }));
    fireEvent.contextMenu(names().getByText("Old trip"));
    await pick("Unarchive");
    await waitFor(() =>
      expect(calls).toContainEqual(["whatsapp_archive", { chat: OLD_TRIP.id, archived: false }]),
    );
    await waitFor(() => expect(toast()?.tone).toBe("error"));
  });

  it("offers to link WhatsApp when signed out", async () => {
    const calls = mockWhatsApp({ signedIn: false });
    renderModule();
    expect(await screen.findByRole("button", { name: "Link WhatsApp" })).toBeTruthy();
    expect(calls.some(([command]) => command === "whatsapp_chats")).toBe(false);
  });
});

describe("whatsappBadge", () => {
  it("counts unread messages, and hides while WhatsApp is on screen", () => {
    expect(whatsappBadge(3, false)).toEqual({ value: 3, danger: false });
    expect(whatsappBadge(3, true)).toBeNull();
    expect(whatsappBadge(0, false)).toBeNull();
  });
});
