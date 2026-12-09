import { render, screen } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createRoot } from "solid-js";
import { describe, expect, it } from "vitest";
import { createColumnWidth, ResizeHandle } from "./ResizeHandle";

// jsdom has no pointer capture.
HTMLElement.prototype.setPointerCapture = () => {};

const RANGE = { initial: 240, min: 180, max: 420 };

function Column(props: { side?: "left" | "right" }) {
  const [width, setWidth] = createColumnWidth("test", RANGE);
  return <ResizeHandle side={props.side} width={width()} onChange={setWidth} {...RANGE} />;
}

describe("createColumnWidth", () => {
  it("starts at the initial width and clamps what is set", () => {
    createRoot((dispose) => {
      const [width, setWidth] = createColumnWidth("test", RANGE);
      expect(width()).toBe(240);
      setWidth(1000);
      expect(width()).toBe(420);
      setWidth(10);
      expect(width()).toBe(180);
      dispose();
    });
  });

  it("remembers the width and clamps a stored value that left the range", () => {
    createRoot((dispose) => {
      const [, setWidth] = createColumnWidth("test", RANGE);
      setWidth(300);
      expect(localStorage.getItem("orbit.width.test")).toBe("300");
      expect(createColumnWidth("test", RANGE)[0]()).toBe(300);
      localStorage.setItem("orbit.width.test", "9999");
      expect(createColumnWidth("test", RANGE)[0]()).toBe(420);
      dispose();
    });
  });
});

describe("ResizeHandle", () => {
  it("exposes the width and changes it by 16px with the arrow keys", async () => {
    const user = userEvent.setup();
    render(() => <Column />);
    const handle = screen.getByRole("separator");
    expect(handle.getAttribute("aria-valuenow")).toBe("240");
    expect(handle.getAttribute("aria-valuemin")).toBe("180");
    expect(handle.getAttribute("aria-valuemax")).toBe("420");
    handle.focus();
    await user.keyboard("{ArrowRight}");
    expect(handle.getAttribute("aria-valuenow")).toBe("256");
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(handle.getAttribute("aria-valuenow")).toBe("224");
  });

  it("works the other way round for a column on its right", async () => {
    const user = userEvent.setup();
    render(() => <Column side="right" />);
    const handle = screen.getByRole("separator");
    handle.focus();
    await user.keyboard("{ArrowLeft}");
    expect(handle.getAttribute("aria-valuenow")).toBe("256");
  });

  it("goes back to the default width on double-click", async () => {
    const user = userEvent.setup();
    render(() => <Column />);
    const handle = screen.getByRole("separator");
    handle.focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    await user.dblClick(handle);
    expect(handle.getAttribute("aria-valuenow")).toBe("240");
  });
});
