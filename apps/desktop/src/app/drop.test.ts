import { createRoot } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dropHover, dropZone, fileSize, handleDrop, zoneAt } from "./drop";

afterEach(() => vi.restoreAllMocks());

/** jsdom has no layout, so no elementFromPoint: answer with a given element. */
function mockPoint(element: Element) {
  const calls: [number, number][] = [];
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (x: number, y: number) => {
      calls.push([x, y]);
      return element;
    },
  });
  return { calls, restore: () => Reflect.deleteProperty(document, "elementFromPoint") };
}

describe("file drops", () => {
  it("go to the innermost drop area under the cursor, in physical pixels", () => {
    createRoot((dispose) => {
      const outer = document.createElement("section");
      const inner = document.createElement("div");
      const label = document.createElement("span");
      inner.append(label);
      outer.append(inner);
      const toOuter = vi.fn();
      const toInner = vi.fn();
      dropZone(outer, toOuter);
      dropZone(inner, toInner);
      Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
      const at = mockPoint(label);

      expect(zoneAt(200, 100)).toBe(inner);
      expect(at.calls[0]).toEqual([100, 50]);
      handleDrop(["/Users/me/notes"], 200, 100);
      expect(toInner).toHaveBeenCalledWith(["/Users/me/notes"], { x: 100, y: 50 });
      expect(toOuter).not.toHaveBeenCalled();
      expect(dropHover()).toBeNull();
      dispose();
      expect(zoneAt(200, 100)).toBeNull();
      at.restore();
    });
  });

  it("shows sizes in kilobytes, then megabytes", () => {
    expect(fileSize(0)).toBe("1 kB");
    expect(fileSize(820 * 1024)).toBe("820 kB");
    expect(fileSize(3.4 * 1024 * 1024)).toBe("3.4 MB");
  });
});
