import { describe, expect, it } from "vitest";
import {
  chatTime,
  dayLabel,
  draft,
  linkParts,
  matchParts,
  nextReaction,
  presenceLabel,
  previewPrefix,
  quoteAuthor,
  recentSenders,
  saveDraft,
  type ThreadMessage,
  threadItems,
} from "./messaging";

const NOW = new Date(2026, 11, 8, 10, 24);
const seconds = (date: Date) => Math.floor(date.getTime() / 1000);
const message = (id: number, minutesAgo: number, fields: Partial<ThreadMessage> = {}) => ({
  id,
  outgoing: false,
  sender: "Lea",
  text: `m${id}`,
  media: null,
  at: seconds(NOW) - minutesAgo * 60,
  ...fields,
});

describe("threadItems", () => {
  it("puts a separator above each day's first message", () => {
    const items = threadItems([message(1, 60 * 30), message(2, 60 * 29), message(3, 5)], NOW);
    expect(items.map((item) => (item.kind === "day" ? item.label : item.key))).toEqual([
      "Yesterday",
      "1",
      "2",
      "Today",
      "3",
    ]);
  });

  it("runs consecutive messages of one sender, broken by another sender, a gap or a new day", () => {
    const items = threadItems(
      [
        message(1, 30),
        message(2, 29),
        message(3, 28, { sender: "Tomas" }),
        message(4, 27, { outgoing: true, sender: null }),
        message(5, 26, { outgoing: true, sender: null }),
        message(6, 10, { outgoing: true, sender: null }),
      ],
      NOW,
    );
    const runs = items.flatMap((item) =>
      item.kind === "message"
        ? [`${item.key}:${item.first ? "F" : ""}${item.last ? "L" : ""}`]
        : [],
    );
    expect(runs).toEqual(["1:F", "2:L", "3:FL", "4:F", "5:L", "6:FL"]);
  });

  it("keeps a service message out of any run", () => {
    const items = threadItems([message(1, 3), message(2, 2, { media: "service" }), message(3, 1)]);
    expect(
      items.filter((item) => item.kind === "message").every((item) => item.first && item.last),
    ).toBe(true);
  });
});

describe("dayLabel and chatTime", () => {
  it("say today, yesterday, a weekday within the week, then a date", () => {
    expect(dayLabel(new Date(2026, 11, 8, 1), NOW)).toBe("Today");
    expect(dayLabel(new Date(2026, 11, 7, 23), NOW)).toBe("Yesterday");
    expect(dayLabel(new Date(2026, 11, 4), NOW)).toBe("Friday");
    expect(dayLabel(new Date(2026, 10, 20), NOW)).toBe("Friday 20 November");
    expect(dayLabel(new Date(2025, 10, 20), NOW)).toBe("20 November 2025");

    expect(chatTime(new Date(2026, 11, 8, 9, 5), NOW)).toMatch(/09:05/);
    expect(chatTime(new Date(2026, 11, 7), NOW)).toBe("Yesterday");
    expect(chatTime(new Date(2026, 11, 4), NOW)).toBe("Fri");
    expect(chatTime(new Date(2026, 10, 20), NOW)).toBe("20 Nov");
  });
});

describe("previewPrefix", () => {
  it("names me, and the sender's first name in groups only", () => {
    expect(previewPrefix(message(1, 1, { outgoing: true, sender: null }), false)).toBe("You:");
    expect(previewPrefix(message(1, 1, { sender: "Lea Martin" }), true)).toBe("Lea:");
    expect(previewPrefix(message(1, 1), false)).toBe("");
  });
});

describe("drafts", () => {
  it("keeps what was typed per chat, and forgets a blank one", () => {
    saveDraft("telegram:1", "half a thought");
    expect(draft("telegram:1")).toBe("half a thought");
    expect(draft("telegram:2")).toBe("");
    saveDraft("telegram:1", "  ");
    expect(draft("telegram:1")).toBe("");
  });
});

describe("linkParts", () => {
  it("splits links from text, trims trailing punctuation and completes bare www links", () => {
    expect(linkParts("see https://a.test/x?y=1, and (www.b.test).")).toEqual([
      { text: "see " },
      { text: "https://a.test/x?y=1", href: "https://a.test/x?y=1" },
      { text: ", and (" },
      { text: "www.b.test", href: "https://www.b.test" },
      { text: ")." },
    ]);
  });

  it("leaves text without a link whole and never makes a javascript: link", () => {
    expect(linkParts("no link here")).toEqual([{ text: "no link here" }]);
    expect(linkParts("javascript:alert(1) www.")).toEqual([{ text: "javascript:alert(1) www." }]);
    expect(linkParts("")).toEqual([]);
  });
});

describe("reactions and quotes", () => {
  it("takes the user's own reaction back and otherwise sets the chosen one", () => {
    const reacted = message(1, 5, {
      reactions: [
        { emoji: "👍", count: 2, mine: true },
        { emoji: "😂", count: 1, mine: false },
      ],
    });
    expect(nextReaction(reacted, "👍")).toBe("");
    expect(nextReaction(reacted, "😂")).toBe("😂");
    expect(nextReaction(message(2, 5), "❤️")).toBe("❤️");
  });

  it("names a quote after the user, its sender, or the person of a one-to-one chat", () => {
    const quote = { id: 1, mine: false, text: "Hi" };
    expect(quoteAuthor({ ...quote, mine: true }, undefined, "Lea", false)).toBe("You");
    expect(quoteAuthor(quote, message(1, 5, { sender: "Tomas" }), "Crew", true)).toBe("Tomas");
    expect(quoteAuthor({ ...quote, sender: "Ana" }, undefined, "Crew", true)).toBe("Ana");
    expect(quoteAuthor(quote, undefined, "Lea", false)).toBe("Lea");
    expect(quoteAuthor(quote, undefined, "Crew", true)).toBeNull();
  });
});

describe("presenceLabel", () => {
  it("says online, then how long ago, then the day", () => {
    const seen = (date: Date) => presenceLabel({ online: false, last_seen: seconds(date) }, NOW);
    expect(presenceLabel({ online: true, last_seen: null }, NOW)).toBe("online");
    expect(presenceLabel({ online: false, last_seen: null }, NOW)).toBe("last seen recently");
    expect(seen(new Date(2026, 11, 8, 10, 19))).toBe("last seen 5 minutes ago");
    expect(seen(new Date(2026, 11, 8, 8, 2))).toMatch(/^last seen today at 08:02/);
    expect(seen(new Date(2026, 11, 7, 22, 0))).toMatch(/^last seen yesterday at 22:00/);
    expect(seen(new Date(2026, 10, 20))).toBe("last seen on 20 Nov");
  });
});

describe("matchParts", () => {
  it("marks the first match, any case, and leaves text without one whole", () => {
    expect(matchParts("See you at 7?", "you")).toEqual([
      { text: "See ", match: false },
      { text: "you", match: true },
      { text: " at 7?", match: false },
    ]);
    expect(matchParts("Crag", "CR")).toEqual([
      { text: "Cr", match: true },
      { text: "ag", match: false },
    ]);
    expect(matchParts("Crag", "rope")).toEqual([{ text: "Crag", match: false }]);
  });
});

describe("recentSenders", () => {
  it("names who wrote lately, newest first, once each, and counts the rest", () => {
    const list = [
      message(1, 50, { sender: "Nora Weiss" }),
      message(2, 40, { sender: "Ines" }),
      message(3, 30, { sender: "Tomas" }),
      message(4, 20, { outgoing: true, sender: null }),
      message(5, 10, { sender: "Lea" }),
      message(6, 5, { sender: "Tomas" }),
    ];
    expect(recentSenders(list)).toBe("Tomas, Lea, Ines +1");
    expect(recentSenders(list, 4)).toBe("Tomas, Lea, Ines, Nora");
    expect(recentSenders([message(1, 5, { outgoing: true, sender: null })])).toBe("");
  });
});
