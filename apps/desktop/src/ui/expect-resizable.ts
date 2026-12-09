import { fireEvent, within } from "@solidjs/testing-library";
import { expect } from "vitest";

export function expectResizable(pane: HTMLElement): void {
  const before = Number.parseInt(pane.style.width, 10);
  fireEvent.keyDown(within(pane).getByRole("separator"), { key: "ArrowLeft" });
  expect(Number.parseInt(pane.style.width, 10)).toBe(before + 16);
}
