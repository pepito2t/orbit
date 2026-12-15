import { cleanup } from "@solidjs/testing-library";
import { afterEach } from "vitest";

// jsdom has no layout engine: give elements a fixed viewport so virtualized lists render rows.
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
if (typeof HTMLElement !== "undefined") {
  globalThis.ResizeObserver ??= ResizeObserverStub;
  Object.defineProperties(HTMLElement.prototype, {
    offsetHeight: { configurable: true, get: () => 600 },
    offsetWidth: { configurable: true, get: () => 400 },
    clientHeight: { configurable: true, get: () => 600 },
  });
  HTMLElement.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 400, 600);
  // Text editors measure the cursor to keep it in view.
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(0, 0, 0, 0);
  Element.prototype.scrollIntoView ??= () => {};

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });
}
