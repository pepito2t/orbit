import { createSignal, type JSX } from "solid-js";
import { t } from "../i18n";

const KEY_STEP = 16;

export interface ColumnWidthRange {
  initial: number;
  min: number;
  max: number;
}

const clamp = (value: number, { min, max }: ColumnWidthRange): number =>
  Math.min(max, Math.max(min, value));

/** A column width in pixels, kept within its range and remembered between launches. */
export function createColumnWidth(
  key: string,
  range: ColumnWidthRange,
): [() => number, (width: number) => void] {
  const storageKey = `orbit.width.${key}`;
  const saved = Number(localStorage.getItem(storageKey));
  const [width, setWidthSignal] = createSignal(clamp(saved || range.initial, range));
  const setWidth = (next: number): void => {
    const clamped = clamp(next, range);
    setWidthSignal(clamped);
    localStorage.setItem(storageKey, String(clamped));
  };
  return [width, setWidth];
}

/** Sits on a column's edge: the parent column must be `relative`. `side` is where the column is. */
export function ResizeHandle(
  props: ColumnWidthRange & {
    width: number;
    onChange: (width: number) => void;
    side?: "left" | "right";
  },
): JSX.Element {
  // Dragging or pushing the edge to the right widens a column on its left and narrows one on its right.
  const growsRight = () => (props.side === "right" ? -1 : 1);
  let drag: { startX: number; startWidth: number } | null = null;

  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot take focus or arrow keys
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("Resize the column")}
      aria-valuenow={props.width}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      tabIndex={0}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag = { startX: event.clientX, startWidth: props.width };
      }}
      onPointerMove={(event) => {
        if (drag) props.onChange(drag.startWidth + growsRight() * (event.clientX - drag.startX));
      }}
      onPointerUp={() => {
        drag = null;
      }}
      onPointerCancel={() => {
        drag = null;
      }}
      onDblClick={() => props.onChange(props.initial)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const edgeMove = event.key === "ArrowRight" ? KEY_STEP : -KEY_STEP;
        props.onChange(props.width + growsRight() * edgeMove);
      }}
      class={`group/resize absolute inset-y-0 z-10 flex w-1.5 cursor-col-resize touch-none select-none ${props.side === "right" ? "left-0 justify-start" : "right-0 justify-end"}`}
    >
      <span class="h-full w-px bg-accent opacity-0 group-hover/resize:opacity-100 group-focus-visible/resize:opacity-100 group-active/resize:opacity-100" />
    </div>
  );
}
