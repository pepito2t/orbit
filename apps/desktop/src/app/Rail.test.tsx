import { render, screen } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { Rail } from "./Rail";

afterEach(() => clearMocks());

describe("Rail", () => {
  it("names every module button with its shortcut, as a tooltip too", () => {
    mockIPC(() => 0);
    render(() => <Rail activeModule="forges" />);
    const forges = screen.getByRole("button", { name: /^Forges \(/ });
    expect(forges.getAttribute("title")).toBe(forges.getAttribute("aria-label"));
    expect(forges.getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("button", { name: /^Repos \(/ })).toBeNull();
  });
});
