import { render } from "@solidjs/testing-library";
import { siGithub, siTelegram } from "simple-icons";
import { describe, expect, it } from "vitest";
import { BrandIcon, brandFill } from "./BrandIcon";

describe("BrandIcon", () => {
  it("draws the logo when the brand is known", () => {
    const { container } = render(() => (
      <BrandIcon icon={siTelegram} name="Telegram" color="#000" />
    ));
    expect(container.querySelector("svg path")?.getAttribute("d")).toBe(siTelegram.path);
    expect(container.querySelector("[aria-hidden=true]")).not.toBeNull();
  });

  it("falls back to the letter tile without an icon", () => {
    const { container } = render(() => <BrandIcon name="Slack" color="#4a154b" />);
    expect(container.querySelector("svg")).toBeNull();
    expect(container.textContent).toBe("S");
  });

  it("lets near-black logos follow the theme", () => {
    expect(brandFill(siGithub.hex)).toBe("currentColor");
    expect(brandFill(siTelegram.hex)).toBe(`#${siTelegram.hex}`);
  });
});
