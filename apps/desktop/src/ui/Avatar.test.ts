import { describe, expect, it } from "vitest";
import { avatarColor, initials } from "./Avatar";

describe("avatar", () => {
  it("takes first and last initials of a name, one letter for an address", () => {
    expect(initials("Camille Rochat")).toBe("CR");
    expect(initials("Jean Paul Sartre")).toBe("JS");
    expect(initials("news@shop.ch")).toBe("N");
    expect(initials("léo")).toBe("L");
  });

  it("gives the same person the same color", () => {
    expect(avatarColor("Camille")).toBe(avatarColor("camille"));
  });
});
