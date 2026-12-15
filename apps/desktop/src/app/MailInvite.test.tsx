import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { InviteView, MailView } from "../bindings";
import { inviteRepeat, inviteWhen, MailInvite } from "./MailInvite";
import { dismissToast, toast } from "./state";

afterEach(() => {
  clearMocks();
  dismissToast();
});

const message: MailView = {
  id: "m1",
  account_id: "acc",
  subject: "Invitation",
  from: { name: "Camille", address: "camille@example.com" },
  reply_to: [],
  to: [],
  cc: [],
  sent_at: new Date().toISOString(),
  body: "",
  html: null,
  attachments: [],
  truncated: false,
  outgoing: false,
  draft: false,
  seen: true,
  starred: false,
  labels: [],
  unsubscribe: null,
};

const invite: InviteView = {
  kind: "request",
  state: "current",
  title: "Budget <img src=x>",
  location: "Room 4",
  start: "2027-01-12T13:00:00Z",
  end: "2027-01-12T14:00:00Z",
  start_date: null,
  end_date: null,
  repeat: null,
  occurrence: false,
  organizer: { name: "Camille", address: "camille@example.com" },
  attendees: [
    {
      email: "me@orbit.test",
      name: null,
      response: "needsAction",
      organizer: false,
      is_self: true,
    },
  ],
  guests: 1,
  answer: null,
  can_answer: true,
  clashes: [],
  unknown_zone: null,
};

function show(change: Partial<InviteView>, answer: () => unknown = () => true) {
  const answered: unknown[] = [];
  let current = { ...invite, ...change };
  mockIPC((command, args) => {
    if (command === "mail_invite") return current;
    if (command === "answer_mail_invite") {
      answered.push(args);
      const result = answer();
      current = { ...current, answer: (args as { response: string }).response };
      return result;
    }
    return null;
  });
  render(() => <MailInvite message={message} />);
  return answered;
}

const button = (name: string) => screen.findByRole("button", { name });

describe("MailInvite", () => {
  it("shows the event as plain text and answers only on a click", async () => {
    const answered = show({ clashes: ["Dentist"] });
    expect(await screen.findByText("Budget <img src=x>")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("camille@example.com", { exact: false })).toBeTruthy();
    expect(screen.getByText("At the same time: Dentist")).toBeTruthy();
    expect(answered).toEqual([]);

    fireEvent.click(await button("Accept"));
    await waitFor(() => expect(toast()?.message).toBe("Reply sent: Accepted"));
    expect(answered).toEqual([{ message: "m1", response: "accepted" }]);
    await waitFor(async () =>
      expect((await button("Accept")).getAttribute("aria-pressed")).toBe("true"),
    );
  });

  it("says when the answer went but the event could not be added", async () => {
    show({}, () => false);
    fireEvent.click(await button("Maybe"));
    await waitFor(() =>
      expect(toast()).toMatchObject({
        tone: "info",
        message: "Reply sent: Maybe. The event couldn't be added to your calendar.",
      }),
    );
    expect((await button("Maybe")).getAttribute("aria-pressed")).toBe("true");
  });

  it("says when the answer could not be sent", async () => {
    show({}, () => {
      throw { kind: "invalid", message: "The server refused the message." };
    });
    fireEvent.click(await button("Decline"));
    await waitFor(() => expect(toast()?.tone).toBe("error"));
    expect((await button("Decline")).getAttribute("aria-pressed")).toBe("false");
  });

  it("offers no answer on a cancelled or replaced event", async () => {
    show({ state: "cancelled", can_answer: false });
    expect(await screen.findByText("Event cancelled")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says who answered", async () => {
    show({
      kind: "reply",
      can_answer: false,
      attendees: [
        {
          email: "ana@example.net",
          name: "Ana",
          response: "declined",
          organizer: false,
          is_self: false,
        },
      ],
    });
    expect(await screen.findByText("Ana: declined")).toBeTruthy();
  });

  it("shows nothing on other mail", async () => {
    let asked = false;
    mockIPC((command) => {
      asked ||= command === "mail_invite";
      return null;
    });
    const { container } = render(() => <MailInvite message={message} />);
    await waitFor(() => expect(asked).toBe(true));
    expect(container.textContent).toBe("");
  });

  it("writes all-day events by their dates, the end being the day after", () => {
    const days = { start: null, end: null, start_date: "2027-02-18", end_date: "2027-02-20" };
    const when = inviteWhen({ ...invite, ...days });
    expect(when).toContain("18");
    expect(when).toContain("19");
    expect(when).not.toContain("20 February");
    expect(when).toContain("All day");
    expect(inviteWhen({ ...invite, ...days, end_date: "2027-02-19" })).not.toContain("19");
  });

  it("puts only simple repetitions in words", () => {
    expect(inviteRepeat("FREQ=WEEKLY;INTERVAL=1;BYDAY=MO")).toBe("Every week");
    expect(inviteRepeat("FREQ=WEEKLY;INTERVAL=2")).toBe("Repeats");
    expect(inviteRepeat("FREQ=WEEKLY;BYDAY=MO,WE")).toBe("Repeats");
    expect(inviteRepeat("nonsense")).toBe("Repeats");
  });
});
