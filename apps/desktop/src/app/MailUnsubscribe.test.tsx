import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { MailView } from "../bindings";
import { MailUnsubscribe, unsubscribeWay } from "./MailUnsubscribe";
import { composing, setComposing } from "./mail";
import { dismissToast, toast } from "./state";

afterEach(() => {
  clearMocks();
  dismissToast();
  setComposing(null);
});

function newsletter(link: string | null, oneClick: boolean): MailView {
  return {
    id: "m1",
    account_id: "acc",
    subject: "Weekly",
    from: { name: "Shop", address: "news@shop.example" },
    reply_to: [],
    to: [],
    cc: [],
    sent_at: new Date().toISOString(),
    body: "Deals.",
    html: null,
    attachments: [],
    truncated: false,
    seen: true,
    outgoing: false,
    draft: false,
    starred: false,
    labels: [],
    unsubscribe: link ? { link, one_click: oneClick } : null,
  };
}

describe("Unsubscribe", () => {
  it("tells the three ways apart", () => {
    expect(unsubscribeWay(newsletter("https://shop.example/u", true))).toBe("one-click");
    expect(unsubscribeWay(newsletter("https://shop.example/u", false))).toBe("web");
    expect(unsubscribeWay(newsletter("MAILTO:u@shop.example", false))).toBe("mail");
    expect(unsubscribeWay(newsletter(null, false))).toBeNull();
  });

  it("sends the one-click request only once confirmed", async () => {
    const asked: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "unsubscribe_mail") asked.push(args);
      return null;
    });
    render(() => <MailUnsubscribe message={newsletter("https://shop.example/u", true)} />);
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Orbit asks the sender");
    expect(asked).toEqual([]);
    const confirm = screen
      .getAllByRole("button", { name: "Unsubscribe" })
      .find((button) => dialog.contains(button));
    fireEvent.click(confirm as HTMLElement);
    await waitFor(() => expect(toast()?.message).toBe("Unsubscribed"));
    expect(asked).toEqual([{ message: "m1" }]);
  });

  it("prepares the unsubscribe mail in the composer", async () => {
    render(() => (
      <MailUnsubscribe message={newsletter("mailto:u@shop.example?subject=stop", false)} />
    ));
    fireEvent.click(screen.getByRole("button", { name: "Unsubscribe" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = screen
      .getAllByRole("button", { name: "Unsubscribe" })
      .find((button) => dialog.contains(button));
    fireEvent.click(confirm as HTMLElement);
    await waitFor(() => expect(composing()?.to).toBe("u@shop.example"));
    expect(composing()?.subject).toBe("stop");
  });

  it("is not offered on mail without the header or sent by you", () => {
    render(() => (
      <MailUnsubscribe message={{ ...newsletter("https://x/u", true), outgoing: true }} />
    ));
    render(() => <MailUnsubscribe message={newsletter(null, false)} />);
    expect(screen.queryByRole("button", { name: "Unsubscribe" })).toBeNull();
  });
});
