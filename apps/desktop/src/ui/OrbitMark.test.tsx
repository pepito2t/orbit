import { render } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import { OrbitMark } from "./OrbitMark";

describe("OrbitMark", () => {
  it("draws the inner orbit in the theme's accent when asked", () => {
    const { container } = render(() => <OrbitMark tone="accent" />);
    const stops = [...container.querySelectorAll("stop")].map((stop) => stop.getAttribute("style"));
    expect(stops).toHaveLength(2);
    expect(stops.every((style) => style?.includes("var(--accent)"))).toBe(true);
  });

  it("keeps the fixed violet by default and no gradient in mono", () => {
    const { container } = render(() => (
      <>
        <OrbitMark />
        <OrbitMark tone="mono" />
      </>
    ));
    expect(container.querySelectorAll("stop")).toHaveLength(2);
    expect(container.querySelector("stop")?.getAttribute("stop-color")).toBe("#9A8FFF");
  });
});
