import { describe, expect, it } from "vitest";
import { appendFilter, daysAgo, folderFilters, isBlankSearch } from "./mail-search";

describe("appendFilter", () => {
  it("adds a filter after the text, quoting a value with spaces", () => {
    expect(appendFilter("", "is", "unread")).toBe("is:unread ");
    expect(appendFilter("budget ", "in", 'Client "big" work')).toBe(
      'budget in:"Client  big  work" ',
    );
  });

  it("leaves the caret right after the colon when the value is still to type", () => {
    expect(appendFilter("budget", "from", "")).toBe("budget from:");
  });

  it("adds the same filter once and replaces a date", () => {
    expect(appendFilter("is:unread budget", "is", "unread")).toBe("is:unread budget ");
    expect(appendFilter("after:2026-01-01 budget", "after", "2026-12-01")).toBe(
      "budget after:2026-12-01 ",
    );
    expect(appendFilter("after:2026-01-01", "before", "2026-12-01")).toBe(
      "after:2026-01-01 before:2026-12-01 ",
    );
  });
});

describe("mail search helpers", () => {
  it("waits for a value before searching", () => {
    for (const blank of ["", "  ", "from:", ' from:"']) expect(isBlankSearch(blank)).toBe(true);
    for (const text of ["a", "from:a", "budget from:"]) expect(isBlankSearch(text)).toBe(false);
  });

  it("counts days in the local calendar", () => {
    expect(daysAgo(7, new Date(2026, 0, 3, 23, 30))).toBe("2025-12-27");
  });

  it("offers the special folders, then each own folder name once", () => {
    const folder = (account_id: string, display: string, role?: "inbox") => ({
      account_id,
      name: display,
      display,
      role: role ?? null,
      selectable: true,
      delimiter: "/",
    });
    const found = folderFilters([
      folder("a", "INBOX", "inbox"),
      folder("a", "Work"),
      folder("b", "Work"),
      folder("b", "Bills"),
    ]);
    expect(found.map((entry) => entry.value)).toEqual([
      "inbox",
      "sent",
      "drafts",
      "archive",
      "spam",
      "trash",
      "Bills",
      "Work",
    ]);
  });
});
