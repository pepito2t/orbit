import { describe, expect, it } from "vitest";
import { trackScrollEdges } from "./scroll-fade";

function scroller(scrollHeight: number, clientHeight: number): HTMLDivElement {
  const element = document.createElement("div");
  Object.defineProperty(element, "scrollHeight", { value: scrollHeight });
  Object.defineProperty(element, "clientHeight", { value: clientHeight });
  return element;
}

describe("trackScrollEdges", () => {
  it("marks only the edges with more to scroll to", () => {
    const element = scroller(500, 200);
    const stop = trackScrollEdges(element);
    expect(element.hasAttribute("data-fade-top")).toBe(false);
    expect(element.hasAttribute("data-fade-bottom")).toBe(true);

    element.scrollTop = 300;
    element.dispatchEvent(new Event("scroll"));
    expect(element.hasAttribute("data-fade-top")).toBe(true);
    expect(element.hasAttribute("data-fade-bottom")).toBe(false);

    stop();
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll"));
    expect(element.hasAttribute("data-fade-top")).toBe(true);
  });

  it("marks nothing when everything fits", () => {
    const element = scroller(200, 200);
    trackScrollEdges(element);
    expect(element.hasAttribute("data-fade-top")).toBe(false);
    expect(element.hasAttribute("data-fade-bottom")).toBe(false);
  });
});
