import { render, screen } from "@solidjs/testing-library";
import { afterAll, expect, it, vi } from "vitest";

// Auckland is UTC+13 in December: local midnight falls mid-morning in UTC, so a UTC "today" would fail.
const zone = process.env.TZ;
process.env.TZ = "Pacific/Auckland";
vi.useFakeTimers({ toFake: ["Date", "setInterval"] });
vi.setSystemTime(new Date(2026, 11, 8, 23, 59, 30));
// The app clock starts when its module loads, so it must load after the fake clock is set.
const { CalendarWeek } = await import("./CalendarWeek");

afterAll(() => {
  vi.useRealTimers();
  process.env.TZ = zone;
});

it("marks today in local time and moves the mark at midnight", () => {
  render(() => (
    <CalendarWeek
      events={[]}
      start={new Date(2026, 11, 7)}
      selectedKey={null}
      keyOf={() => ""}
      onSelect={() => {}}
      onOpen={() => {}}
      onCreate={() => {}}
    />
  ));
  const week = screen.getByRole("region", { name: "Week" });
  const today = () => week.querySelector('[aria-current="date"]')?.textContent;
  const line = () => week.querySelector<HTMLElement>("[data-now-line]");
  expect(today()).toContain("8");
  expect(line()?.style.left).toContain("14.2857%");

  vi.advanceTimersByTime(60_000);
  expect(today()).toContain("9");
  expect(line()?.style.left).toContain("28.5714%");
  expect(line()?.style.top).toBe("0px");
});
