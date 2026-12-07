import { render, screen } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { Rail } from "./Rail";

afterEach(() => clearMocks());

describe("Rail", () => {
  it("names every module button with its shortcut, as a tooltip too", () => {
    mockIPC(() => 0);
    render(() => <Rail activeModule="repos" />);
    const repos = screen.getByRole("button", { name: /^Dépôts \(/ });
    expect(repos.getAttribute("title")).toBe(repos.getAttribute("aria-label"));
    expect(repos.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: /^Forges \(/ })).toBeTruthy();
  });
});
