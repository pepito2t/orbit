import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { openExternal } from "./links";
import { ChatPane } from "./MessageThread";
import type { ThreadMessage } from "./messaging";

vi.mock("./links", () => ({ openExternal: vi.fn() }));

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

function renderPane(messages: ThreadMessage[], group = true) {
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
      onSend={async () => null}
      onSendFile={async () => null}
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
    expect(mine.parentElement?.parentElement?.classList.contains("justify-end")).toBe(true);
    expect(theirs.parentElement?.parentElement?.classList.contains("justify-end")).toBe(false);
    expect(screen.getAllByText("Lea")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Today" })).toBeTruthy();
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

  it("keeps a draft per chat", () => {
    const { setChat } = renderPane([message(1)]);
    const field = screen.getByLabelText("Message") as HTMLTextAreaElement;
    fireEvent.input(field, { target: { value: "Half a thought" } });
    setChat("chat:2");
    expect(field.value).toBe("");
    setChat("chat:1");
    expect(field.value).toBe("Half a thought");
  });
});
