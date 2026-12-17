import { render } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import { OrbitMark } from "./OrbitMark";

describe("OrbitMark", () => {
  it("is decorative without a label and announced with one", () => {
    const { container } = render(() => (
      <>
        <OrbitMark />
        <OrbitMark label="Loading" />
      </>
    ));
    const [decorative, labelled] = [...container.querySelectorAll("svg")];
    expect(decorative?.getAttribute("aria-hidden")).toBe("true");
    expect(labelled?.getAttribute("role")).toBe("img");
    expect(labelled?.getAttribute("aria-label")).toBe("Loading");
  });
});
