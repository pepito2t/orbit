import { createSignal, type JSX } from "solid-js";
import { t } from "../i18n";

export interface DialogSizeRange {
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
}

interface Size {
  width: number;
  height: number;
}

const WINDOW_MARGIN = 32;

const fitToWindow = (size: Size, range: DialogSizeRange): Size => ({
  width: Math.max(
    range.minWidth,
    Math.min(window.innerWidth - WINDOW_MARGIN, size.width || range.width),
  ),
  height: Math.max(
    range.minHeight,
    Math.min(window.innerHeight - WINDOW_MARGIN, size.height || range.height),
  ),
});

function loadSize(storageKey: string, range: DialogSizeRange): Size {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Partial<Size>;
    return fitToWindow({ width: Number(saved.width), height: Number(saved.height) }, range);
  } catch {
    return fitToWindow(range, range);
  }
}

/** A dialog's size in pixels, kept within the window and remembered between launches. */
export function createDialogSize(key: string, range: DialogSizeRange) {
  const storageKey = `orbit.size.${key}`;
  const [size, setSizeSignal] = createSignal(loadSize(storageKey, range));
  const [maximized, setMaximized] = createSignal(false);
  const setSize = (next: Size): void => {
    const fitted = fitToWindow(next, range);
    setSizeSignal(fitted);
    localStorage.setItem(storageKey, JSON.stringify(fitted));
  };
  const style = (): JSX.CSSProperties =>
    maximized()
      ? {
          width: `calc(100vw - ${WINDOW_MARGIN}px)`,
          height: `calc(100vh - ${WINDOW_MARGIN}px)`,
          "margin-top": `calc(${WINDOW_MARGIN / 2}px - 12vh)`,
        }
      : {
          width: `${size().width}px`,
          height: `${size().height}px`,
          "max-width": `calc(100vw - ${WINDOW_MARGIN}px)`,
          "max-height": `calc(100vh - 12vh - ${WINDOW_MARGIN / 2}px)`,
        };
  return { size, setSize, maximized, toggleMaximized: () => setMaximized((on) => !on), style };
}

type Axes = "width" | "height" | "both";

/** The dialog is centred, so a dragged edge moves the opposite one by as much: the size changes twice as fast as the pointer. */
function EdgeHandle(props: {
  axes: Axes;
  size: Size;
  onChange: (size: Size) => void;
  class: string;
}): JSX.Element {
  let drag: { x: number; y: number; start: Size } | null = null;
  const widthAxis = () => props.axes !== "height";
  const heightAxis = () => props.axes !== "width";
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot receive pointer capture handlers cleanly
    <div
      role="separator"
      aria-label={t("Resize the window")}
      data-resize={props.axes}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag = { x: event.clientX, y: event.clientY, start: props.size };
      }}
      onPointerMove={(event) => {
        if (!drag) return;
        props.onChange({
          width: drag.start.width + (widthAxis() ? 2 * (event.clientX - drag.x) : 0),
          height: drag.start.height + (heightAxis() ? 2 * (event.clientY - drag.y) : 0),
        });
      }}
      onPointerUp={() => {
        drag = null;
      }}
      onPointerCancel={() => {
        drag = null;
      }}
      class={`absolute z-10 touch-none select-none ${props.class}`}
    />
  );
}

/** Grips on the right edge, the bottom edge and the bottom-right corner of a `relative` dialog. */
export function DialogResizeHandles(props: {
  size: Size;
  onChange: (size: Size) => void;
}): JSX.Element {
  return (
    <>
      <EdgeHandle axes="width" {...props} class="inset-y-3 -right-1 w-2 cursor-ew-resize" />
      <EdgeHandle axes="height" {...props} class="inset-x-3 -bottom-1 h-2 cursor-ns-resize" />
      <EdgeHandle axes="both" {...props} class="-right-1 -bottom-1 size-4 cursor-nwse-resize" />
    </>
  );
}
