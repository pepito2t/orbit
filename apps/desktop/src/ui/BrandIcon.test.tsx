import { siGithub, siTelegram } from "simple-icons";
import { describe, expect, it } from "vitest";
import { brandFill } from "./BrandIcon";

describe("BrandIcon", () => {
  it("lets near-black logos follow the theme", () => {
    expect(brandFill(siGithub.hex)).toBe("currentColor");
    expect(brandFill(siTelegram.hex)).toBe(`#${siTelegram.hex}`);
  });
});
