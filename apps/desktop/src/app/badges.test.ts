import { describe, expect, it } from "vitest";
import type { BadgeCounts } from "../bindings";
import { trayAttention, visibleBadge, waiting } from "./badges";

const counts: BadgeCounts = {
  mail: 3,
  event_soon: false,
  invitations: 2,
  tasks_overdue: 1,
  tasks_today: 2,
  forges: 0,
  agent_waiting: true,
};

describe("rail badges", () => {
  it("counts what waits in each app", () => {
    expect(waiting(counts, "mail")).toEqual({ value: 3, danger: false });
    expect(waiting(counts, "tasks")).toEqual({ value: 3, danger: true });
    expect(waiting({ ...counts, tasks_overdue: 0 }, "tasks")).toEqual({ value: 2, danger: false });
    expect(waiting(counts, "calendar")).toEqual({ value: 2, danger: false });
    expect(waiting({ ...counts, event_soon: true }, "calendar")).toEqual({
      value: null,
      danger: false,
    });
    expect(waiting(counts, "forges")).toBeNull();
    expect(waiting(counts, "agents")).toEqual({ value: null, danger: false });
  });

  it("hides what was seen until the count grows, and follows the style", () => {
    const mail = waiting(counts, "mail");
    expect(visibleBadge(mail, 0, false, "number")).toEqual({ value: 3, danger: false });
    expect(visibleBadge(mail, 3, false, "number")).toBeNull();
    expect(visibleBadge(mail, 2, false, "number")).toEqual({ value: 3, danger: false });
    expect(visibleBadge(mail, 0, true, "number")).toBeNull();
    expect(visibleBadge(mail, 0, false, "dot")).toEqual({ value: null, danger: false });
    expect(visibleBadge(mail, 0, false, "none")).toBeNull();
    const agent = waiting(counts, "agents");
    expect(visibleBadge(agent, 5, false, "number")).toEqual({ value: null, danger: false });
  });
});

describe("tray attention", () => {
  const count = { value: 2, danger: false };
  const dot = { value: null, danger: false };

  it("picks the color by priority: meeting, mail, Telegram, then the rest", () => {
    const all = { calendar: dot, mail: count, telegram: count, whatsapp: count };
    expect(trayAttention(all)).toBe("meeting");
    expect(trayAttention({ ...all, calendar: null })).toBe("mail");
    expect(trayAttention({ ...all, calendar: null, mail: null })).toBe("telegram");
    expect(trayAttention({ calendar: null, mail: null, telegram: null, whatsapp: count })).toBe(
      "other",
    );
  });

  it("counts pending invitations as the rest, not as a meeting", () => {
    expect(trayAttention({ calendar: count })).toBe("other");
  });

  it("is null once everything is seen", () => {
    expect(trayAttention({ calendar: null, mail: null, tasks: null })).toBeNull();
  });
});
