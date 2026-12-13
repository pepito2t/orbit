import { fireEvent, render } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import { Avatar, avatarColor, initials } from "./Avatar";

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

  it("keeps the initials until the photo has loaded, and after it fails", () => {
    const { container } = render(() => (
      <Avatar name="Camille Rochat" src="https://avatars.githubusercontent.com/u/1?s=64" />
    ));
    const photo = container.querySelector("img") as HTMLImageElement;
    expect(container.textContent).toBe("CR");
    expect(photo.classList.contains("opacity-0")).toBe(true);
    fireEvent.load(photo);
    expect(container.textContent).toBe("");
    expect(photo.classList.contains("opacity-0")).toBe(false);
  });

  it("shows the initials when the photo fails", () => {
    const { container } = render(() => <Avatar name="Camille Rochat" src="https://x.test/a.png" />);
    fireEvent.error(container.querySelector("img") as HTMLImageElement);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("CR");
  });
});
