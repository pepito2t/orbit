import { createVirtualizer } from "@tanstack/solid-virtual";
import Redo2 from "lucide-solid/icons/redo-2";
import Undo2 from "lucide-solid/icons/undo-2";
import X from "lucide-solid/icons/x";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  For,
  Index,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { t } from "../i18n";
import { copyText } from "../ui/clipboard";
import { field, iconButton, NO_TEXT_ASSIST } from "../ui/inputs";
import { OpenUrlButton } from "../ui/OpenUrlButton";
import { RowMenu, type RowMenuItem } from "../ui/RowMenu";
import { type CsvFile, parseCsv, parseTsv, toCsv, toTsv } from "./csv";
import {
  type CellValue,
  cellName,
  columnName,
  FormulaError,
  formatValue,
  SheetDate,
  SheetEngine,
} from "./formula";
import {
  type CellRange,
  cellText,
  clearRange,
  deleteColumns,
  deleteRows,
  fillRange,
  filteredRows,
  insertColumns,
  insertRows,
  moveBlock,
  normalize,
  type Rows,
  readBlock,
  sortRows,
  writeBlock,
} from "./sheet-ops";

const ROW_HEIGHT = 28;
const HEADER_HEIGHT = 28;
const ROW_HEADER_WIDTH = 48;
const DEFAULT_WIDTH = 112;
const MIN_WIDTH = 40;
const HISTORY_LIMIT = 200;

interface Cell {
  row: number;
  col: number;
}

interface Editing extends Cell {
  text: string;
}

function trimTrailingEmptyRows(rows: Rows): Rows {
  let end = rows.length;
  while (end > 0 && (rows[end - 1] ?? []).every((text) => text === "")) end--;
  return end === rows.length ? rows : rows.slice(0, end);
}

function alignment(value: CellValue): string {
  if (typeof value === "number" || value instanceof SheetDate) return "justify-end";
  if (typeof value === "boolean" || value instanceof FormulaError) return "justify-center";
  return "justify-start";
}

function loadWidths(key: string | undefined): number[] {
  if (!key) return [];
  const saved = localStorage.getItem(`orbit.sheet.widths:${key}`);
  if (!saved) return [];
  try {
    const parsed: unknown = JSON.parse(saved);
    return Array.isArray(parsed)
      ? parsed.map((width) => (typeof width === "number" ? width : DEFAULT_WIDTH))
      : [];
  } catch (failure) {
    console.warn("ignoring unreadable sheet column widths", failure);
    return [];
  }
}

/**
 * A spreadsheet over the text of a CSV file. Formulas live in the cells as typed (`=SUM(A1:A3)`);
 * every edit hands the new file text to `onChange`.
 */
export function SheetView(props: {
  text: string;
  onChange: (text: string) => void;
  widthsKey?: string;
}): JSX.Element {
  // A new sheet ends with a newline, as spreadsheet apps write CSV.
  const read = (text: string): CsvFile => ({
    ...parseCsv(text),
    ...(text === "" ? { trailingNewline: true } : {}),
  });
  let file = read(props.text);
  let lastText = props.text;
  const [rows, setRows] = createSignal<Rows>(file.rows);
  const engine = new SheetEngine(file.rows);
  const computed = createMemo(
    () => {
      engine.setRows(rows());
      return engine;
    },
    undefined,
    { equals: false },
  );
  const past: Rows[] = [];
  const future: Rows[] = [];
  const [historyVersion, setHistoryVersion] = createSignal(0);

  createEffect(() => {
    if (props.text === lastText) return;
    lastText = props.text;
    file = read(props.text);
    past.length = 0;
    future.length = 0;
    batch(() => {
      setRows(file.rows);
      setHistoryVersion((version) => version + 1);
    });
  });

  const show = (next: Rows) => {
    const tidy = trimTrailingEmptyRows(next);
    setRows(tidy);
    file = { ...file, rows: tidy };
    lastText = toCsv(file);
    props.onChange(lastText);
  };
  const commit = (next: Rows) => {
    past.push(rows());
    if (past.length > HISTORY_LIMIT) past.shift();
    future.length = 0;
    setHistoryVersion((version) => version + 1);
    show(next);
  };
  const undo = () => {
    const previous = past.pop();
    if (!previous) return;
    future.push(rows());
    setHistoryVersion((version) => version + 1);
    show(previous);
  };
  const redo = () => {
    const next = future.pop();
    if (!next) return;
    past.push(rows());
    setHistoryVersion((version) => version + 1);
    show(next);
  };
  const canUndo = () => historyVersion() >= 0 && past.length > 0;
  const canRedo = () => historyVersion() >= 0 && future.length > 0;

  const rowCount = () => Math.max(rows().length + 20, 100);
  const columns = () =>
    Math.max(rows().reduce((widest, line) => Math.max(widest, line.length), 0) + 5, 26);

  const [widths, setWidths] = createSignal<number[]>(loadWidths(props.widthsKey));
  const widthOf = (col: number) => widths()[col] ?? DEFAULT_WIDTH;
  const offsets = createMemo(() => {
    const list = [0];
    for (let col = 0; col < columns(); col++) list.push((list[col] ?? 0) + widthOf(col));
    return list;
  });
  const offset = (col: number) => offsets()[col] ?? 0;

  const [filter, setFilter] = createSignal<{ col: number; text: string } | null>(null);
  const visible = createMemo(() => filteredRows(rowCount(), computed(), filter()));
  const position = (row: number) => visible().indexOf(row);

  const [anchor, setAnchor] = createSignal<Cell>({ row: 0, col: 0 });
  const [focus, setFocus] = createSignal<Cell>({ row: 0, col: 0 });
  const range = createMemo(() => normalize(anchor(), focus()));
  const inRange = (row: number, col: number) => {
    const area = range();
    return row >= area.top && row <= area.bottom && col >= area.left && col <= area.right;
  };
  const [editing, setEditing] = createSignal<Editing | null>(null);
  const [fillTarget, setFillTarget] = createSignal<CellRange | null>(null);

  let scroller: HTMLDivElement | undefined;
  let editor: HTMLInputElement | undefined;
  let filterInput: HTMLInputElement | undefined;
  let pasteSink: HTMLTextAreaElement | undefined;
  const virtualizer = createVirtualizer({
    get count() {
      return visible().length;
    },
    getScrollElement: () => scroller ?? null,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    paddingStart: HEADER_HEIGHT,
  });
  const columnVirtualizer = createVirtualizer({
    horizontal: true,
    get count() {
      return columns();
    },
    getScrollElement: () => scroller ?? null,
    estimateSize: widthOf,
    overscan: 4,
    paddingStart: ROW_HEADER_WIDTH,
  });
  // Widths are read once per column and cached: a resize must drop the cache.
  createEffect(on(widths, () => columnVirtualizer.measure(), { defer: true }));
  const shownColumns = () => columnVirtualizer.getVirtualItems().map((item) => item.index);
  const leadingWidth = () => offset(shownColumns()[0] ?? 0);

  const reveal = (cell: Cell) => {
    const index = position(cell.row);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" });
    if (!scroller) return;
    const left = offset(cell.col);
    const right = left + widthOf(cell.col);
    const view = scroller.clientWidth - ROW_HEADER_WIDTH;
    if (left < scroller.scrollLeft) scroller.scrollLeft = left;
    else if (right > scroller.scrollLeft + view) scroller.scrollLeft = right - view;
  };

  const select = (cell: Cell, extend = false) => {
    batch(() => {
      if (!extend) setAnchor(cell);
      setFocus(cell);
    });
    reveal(cell);
  };

  const move = (rowStep: number, colStep: number, extend: boolean) => {
    const from = extend ? focus() : anchor();
    const list = visible();
    const index = Math.min(Math.max(list.indexOf(from.row) + rowStep, 0), list.length - 1);
    const col = Math.min(Math.max(from.col + colStep, 0), columns() - 1);
    select({ row: list[index] ?? from.row, col }, extend);
  };

  const startEditing = (text?: string) => {
    const cell = anchor();
    setEditing({ ...cell, text: text ?? cellText(rows(), cell.row, cell.col) });
    queueMicrotask(() => {
      editor?.focus();
      editor?.setSelectionRange(editor.value.length, editor.value.length);
    });
  };

  const finishEditing = (rowStep: number, colStep: number) => {
    const current = editing();
    if (!current) return;
    setEditing(null);
    if (current.text !== cellText(rows(), current.row, current.col)) {
      commit(writeBlock(rows(), current.row, current.col, [[current.text]]));
    }
    if (rowStep !== 0 || colStep !== 0) move(rowStep, colStep, false);
    scroller?.focus();
  };

  const cancelEditing = () => {
    setEditing(null);
    scroller?.focus();
  };

  const selectedRows = () => ({ at: range().top, count: range().bottom - range().top + 1 });
  const selectedColumns = () => ({ at: range().left, count: range().right - range().left + 1 });

  let lastCopy: { tsv: string; from: Cell } | null = null;
  const copiedText = () => {
    const area = range();
    const tsv = toTsv(readBlock(rows(), area));
    lastCopy = { tsv, from: { row: area.top, col: area.left } };
    return tsv;
  };
  const paste = (text: string) => {
    const target = range();
    const block = parseTsv(text);
    if (block.length === 0) return;
    const moved =
      lastCopy?.tsv === text
        ? moveBlock(block, target.top - lastCopy.from.row, target.left - lastCopy.from.col)
        : block;
    commit(writeBlock(rows(), target.top, target.left, moved));
    const width = Math.max(...moved.map((line) => line.length));
    batch(() => {
      setAnchor({ row: target.top, col: target.left });
      setFocus({ row: target.top + moved.length - 1, col: target.left + width - 1 });
    });
  };
  const cut = () => {
    void copyText(copiedText());
    lastCopy = null;
    commit(clearRange(rows(), range()));
  };
  const pasteFromMenu = async () => {
    try {
      paste(await navigator.clipboard.readText());
    } catch (failure) {
      console.warn("clipboard read refused, pasting the last copy", failure);
      if (lastCopy) paste(lastCopy.tsv);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (editing() || event.target !== scroller) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key;
    const steps: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    const step = steps[key];
    if (step) move(step[0], step[1], event.shiftKey);
    else if (key === "Tab") move(0, event.shiftKey ? -1 : 1, false);
    else if (key === "Enter" || key === "F2") startEditing();
    else if (key === "Delete" || key === "Backspace") commit(clearRange(rows(), range()));
    else if (mod && key.toLowerCase() === "c") void copyText(copiedText());
    else if (mod && key.toLowerCase() === "x") cut();
    else if (mod && key.toLowerCase() === "v") {
      // A div gets no paste event in every web view, so the paste lands in a hidden field instead.
      if (pasteSink) {
        pasteSink.value = "";
        pasteSink.focus();
      }
      return;
    } else if (mod && key.toLowerCase() === "z") event.shiftKey ? redo() : undo();
    else if (mod && key.toLowerCase() === "y") redo();
    else if (key.length === 1 && !mod && !event.altKey) startEditing(key);
    else return;
    event.preventDefault();
  };

  const onEditorKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter") finishEditing(event.shiftKey ? -1 : 1, 0);
    else if (event.key === "Tab") finishEditing(0, event.shiftKey ? -1 : 1);
    else if (event.key === "Escape") cancelEditing();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const cellAt = (target: EventTarget | null): Cell | null => {
    const element = target instanceof Element ? target.closest("[data-cell]") : null;
    const [row, col] = (element?.getAttribute("data-cell") ?? "").split(":").map(Number);
    return row === undefined || col === undefined || Number.isNaN(row) || Number.isNaN(col)
      ? null
      : { row, col };
  };

  let dragging = false;
  const stopDragging = () => {
    dragging = false;
    const target = fillTarget();
    if (!target) return;
    setFillTarget(null);
    const source = range();
    if (
      target.top === source.top &&
      target.bottom === source.bottom &&
      target.left === source.left &&
      target.right === source.right
    )
      return;
    commit(fillRange(rows(), source, target));
    batch(() => {
      setAnchor({ row: target.top, col: target.left });
      setFocus({ row: target.bottom, col: target.right });
    });
  };
  window.addEventListener("pointerup", stopDragging);
  onCleanup(() => window.removeEventListener("pointerup", stopDragging));

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    const cell = cellAt(event.target);
    if (!cell) return;
    if (editing()) finishEditing(0, 0);
    select(cell, event.shiftKey);
    dragging = true;
  };
  const onPointerOver = (event: PointerEvent) => {
    const cell = cellAt(event.target);
    if (!cell) return;
    const source = fillTarget() && range();
    if (source) {
      const down = cell.row - source.bottom;
      const up = source.top - cell.row;
      const right = cell.col - source.right;
      const left = source.left - cell.col;
      const vertical = Math.max(down, up);
      if (vertical <= 0 && Math.max(right, left) <= 0) setFillTarget(source);
      else if (vertical >= Math.max(right, left)) {
        setFillTarget({
          ...source,
          top: Math.min(source.top, cell.row),
          bottom: Math.max(source.bottom, cell.row),
        });
      } else {
        setFillTarget({
          ...source,
          left: Math.min(source.left, cell.col),
          right: Math.max(source.right, cell.col),
        });
      }
    } else if (dragging) {
      setFocus(cell);
    }
  };

  const selectRow = (row: number, extend: boolean) => {
    batch(() => {
      if (!extend) setAnchor({ row, col: 0 });
      else setAnchor({ row: anchor().row, col: 0 });
      setFocus({ row, col: columns() - 1 });
    });
  };
  const selectColumn = (col: number, extend: boolean) => {
    batch(() => {
      if (!extend) setAnchor({ row: 0, col });
      else setAnchor({ row: 0, col: anchor().col });
      setFocus({ row: rowCount() - 1, col });
    });
  };

  const saveWidths = () => {
    if (props.widthsKey)
      localStorage.setItem(`orbit.sheet.widths:${props.widthsKey}`, JSON.stringify(widths()));
  };
  // Widths follow their column when columns are inserted or deleted before it.
  const spliceWidths = (at: number, deleted: number, inserted: number) => {
    if (widths().length <= at) return;
    const next = widths().slice();
    next.splice(at, deleted, ...Array<number>(inserted).fill(DEFAULT_WIDTH));
    setWidths(next);
    saveWidths();
  };
  const insertColumnsAt = (at: number) => {
    commit(insertColumns(rows(), at, 1));
    spliceWidths(at, 0, 1);
  };

  const startResize = (event: PointerEvent, col: number) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = widthOf(col);
    const onMove = (moveEvent: PointerEvent) => {
      const next = widths().slice();
      while (next.length <= col) next.push(DEFAULT_WIDTH);
      next[col] = Math.max(MIN_WIDTH, Math.round(startWidth + moveEvent.clientX - startX));
      setWidths(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      saveWidths();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const rowItems = (): RowMenuItem[] => {
    const { at, count } = selectedRows();
    return [
      { label: t("Insert row above"), run: () => commit(insertRows(rows(), at, 1)) },
      { label: t("Insert row below"), run: () => commit(insertRows(rows(), at + count, 1)) },
      {
        label: count > 1 ? t("Delete {count} rows", { count }) : t("Delete row"),
        danger: true,
        run: () => commit(deleteRows(rows(), at, count)),
      },
    ];
  };
  const columnItems = (): RowMenuItem[] => {
    const { at, count } = selectedColumns();
    return [
      { label: t("Insert column left"), run: () => insertColumnsAt(at) },
      { label: t("Insert column right"), run: () => insertColumnsAt(at + count) },
      {
        label: count > 1 ? t("Delete {count} columns", { count }) : t("Delete column"),
        danger: true,
        run: () => {
          commit(deleteColumns(rows(), at, count));
          spliceWidths(at, count, 0);
        },
      },
    ];
  };
  const sortItems = (col: number): RowMenuItem[] => [
    { label: t("Sort A to Z"), run: () => commit(sortRows(rows(), computed(), col, false)) },
    { label: t("Sort Z to A"), run: () => commit(sortRows(rows(), computed(), col, true)) },
  ];
  const filterColumn = (col: number, text: string) => {
    setFilter({ col, text });
    queueMicrotask(() => filterInput?.focus());
  };

  const itemsFor = (key: string): RowMenuItem[][] => {
    const [kind, first, second] = key.split(":");
    const a = Number(first);
    const b = Number(second);
    if (kind === "row") {
      if (a < range().top || a > range().bottom || range().right - range().left < columns() - 1)
        selectRow(a, false);
      return [rowItems()];
    }
    if (kind === "col") {
      if (a < range().left || a > range().right || range().bottom - range().top < rowCount() - 1)
        selectColumn(a, false);
      return [
        columnItems(),
        sortItems(a),
        [{ label: t("Filter this column"), run: () => filterColumn(a, "") }],
      ];
    }
    if (!inRange(a, b)) select({ row: a, col: b });
    return [
      [
        { label: t("Cut"), run: cut },
        { label: t("Copy"), run: () => void copyText(copiedText()) },
        { label: t("Paste"), run: () => void pasteFromMenu() },
      ],
      rowItems(),
      columnItems(),
      [
        ...sortItems(b),
        {
          label: t("Filter by this value"),
          run: () => filterColumn(b, formatValue(computed().value(a, b))),
        },
      ],
      [{ label: t("Clear"), run: () => commit(clearRange(rows(), range())) }],
    ];
  };

  const rect = (area: CellRange) => {
    const top = position(area.top);
    const bottom = position(area.bottom);
    if (top < 0 || bottom < 0) return null;
    return {
      left: `${ROW_HEADER_WIDTH + offset(area.left)}px`,
      top: `${HEADER_HEIGHT + top * ROW_HEIGHT}px`,
      width: `${offset(area.right + 1) - offset(area.left)}px`,
      height: `${(bottom - top + 1) * ROW_HEIGHT}px`,
    };
  };

  const active = () => anchor();
  const barText = () => editing()?.text ?? cellText(rows(), active().row, active().col);
  const totalWidth = () => ROW_HEADER_WIDTH + offset(columns());

  return (
    <div class="flex h-full min-h-0 flex-col bg-bg text-text">
      <div class="flex h-10 shrink-0 items-center gap-1.5 border-b border-border px-2">
        <button
          type="button"
          class={`${iconButton} size-7`}
          title={t("Undo")}
          aria-label={t("Undo")}
          disabled={!canUndo()}
          onClick={undo}
        >
          <Undo2 size={15} />
        </button>
        <button
          type="button"
          class={`${iconButton} size-7`}
          title={t("Redo")}
          aria-label={t("Redo")}
          disabled={!canRedo()}
          onClick={redo}
        >
          <Redo2 size={15} />
        </button>
        <span
          class="ml-1 w-16 shrink-0 text-center font-mono text-mono text-muted"
          title={t("Selected cell")}
        >
          {cellName(active().row, active().col)}
        </span>
        <span class="font-mono text-mono text-faint italic">fx</span>
        <input
          {...NO_TEXT_ASSIST}
          class={`${field} h-7 min-w-0 flex-1 font-mono text-mono`}
          aria-label={t("Formula bar")}
          value={barText()}
          onInput={(event) => setEditing({ ...active(), text: event.currentTarget.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter") finishEditing(1, 0);
            else if (event.key === "Escape") cancelEditing();
            else return;
            event.preventDefault();
          }}
          onBlur={(event) => {
            if (event.relatedTarget !== editor) finishEditing(0, 0);
          }}
        />
      </div>
      <Show when={filter()}>
        {(current) => (
          <div class="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-row">
            <span class="text-muted">
              {t("Rows where {column} contains", {
                column: cellText(rows(), 0, current().col) || columnName(current().col),
              })}
            </span>
            <input
              {...NO_TEXT_ASSIST}
              ref={filterInput}
              class={`${field} h-7 w-56`}
              aria-label={t("Filter text")}
              value={current().text}
              onInput={(event) =>
                setFilter({ col: current().col, text: event.currentTarget.value })
              }
            />
            <button
              type="button"
              class={`${iconButton} size-7`}
              title={t("Clear filter")}
              aria-label={t("Clear filter")}
              onClick={() => setFilter(null)}
            >
              <X size={15} />
            </button>
          </div>
        )}
      </Show>
      <RowMenu itemsFor={itemsFor} class="min-h-0 flex-1">
        {/* biome-ignore lint/a11y/useSemanticElements: a virtualized grid cannot be a <table> */}
        <div
          ref={scroller}
          tabindex="0"
          role="grid"
          aria-label={t("Sheet")}
          aria-rowcount={rowCount()}
          aria-colcount={columns()}
          class="relative h-full select-none overflow-auto outline-none"
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerOver={onPointerOver}
          onDblClick={(event) => {
            if (cellAt(event.target)) startEditing();
          }}
        >
          <div
            class="relative"
            style={{ height: `${virtualizer.getTotalSize()}px`, width: `${totalWidth()}px` }}
          >
            <div
              class="sticky top-0 z-20 flex border-b border-border bg-elev-1"
              style={{ height: `${HEADER_HEIGHT}px`, width: `${totalWidth()}px` }}
            >
              <div
                class="sticky left-0 z-10 shrink-0 border-r border-border bg-elev-1"
                style={{ width: `${ROW_HEADER_WIDTH}px` }}
              />
              <div class="shrink-0" style={{ width: `${leadingWidth()}px` }} />
              <Index each={shownColumns()}>
                {(col) => (
                  <div
                    data-row-key={`col:${col()}`}
                    class="relative flex shrink-0 items-center justify-center border-r border-border font-mono text-mono text-muted hover:bg-hover"
                    classList={{
                      "bg-selected text-text": col() >= range().left && col() <= range().right,
                    }}
                    style={{ width: `${widthOf(col())}px` }}
                    onPointerDown={(event) => {
                      if (event.button === 0) selectColumn(col(), event.shiftKey);
                    }}
                  >
                    {columnName(col())}
                    <Show when={filter()?.col === col()}>
                      <span class="ml-1 size-1.5 rounded-full bg-accent" />
                    </Show>
                    <div
                      class="absolute top-0 right-[-3px] z-10 h-full w-1.5 cursor-col-resize hover:bg-accent"
                      onPointerDown={(event) => startResize(event, col())}
                    />
                  </div>
                )}
              </Index>
            </div>
            <For each={virtualizer.getVirtualItems()}>
              {(item) => {
                const row = () => visible()[item.index] ?? 0;
                return (
                  <div
                    class="absolute left-0 flex"
                    style={{
                      top: `${item.start}px`,
                      height: `${ROW_HEIGHT}px`,
                      width: `${totalWidth()}px`,
                    }}
                  >
                    <div
                      data-row-key={`row:${row()}`}
                      class="sticky left-0 z-10 flex shrink-0 items-center justify-center border-r border-b border-border bg-elev-1 font-mono text-mono text-muted hover:bg-hover"
                      classList={{
                        "bg-selected text-text": row() >= range().top && row() <= range().bottom,
                      }}
                      style={{ width: `${ROW_HEADER_WIDTH}px` }}
                      onPointerDown={(event) => {
                        if (event.button === 0) selectRow(row(), event.shiftKey);
                      }}
                    >
                      {row() + 1}
                    </div>
                    <div class="shrink-0" style={{ width: `${leadingWidth()}px` }} />
                    <Index each={shownColumns()}>
                      {(col) => {
                        const value = () => computed().value(row(), col());
                        return (
                          // biome-ignore lint/a11y: cells stay unfocusable; the grid owns focus and keys
                          <div
                            data-cell={`${row()}:${col()}`}
                            data-row-key={`cell:${row()}:${col()}`}
                            role="gridcell"
                            class={`group flex shrink-0 items-center overflow-hidden border-r border-b border-border px-1.5 text-row whitespace-nowrap ${alignment(value())}`}
                            classList={{
                              "bg-selected": inRange(row(), col()),
                              "text-danger": value() instanceof FormulaError,
                            }}
                            style={{ width: `${widthOf(col())}px` }}
                          >
                            <span class="truncate">{formatValue(value())}</span>
                            <OpenUrlButton value={value()} />
                          </div>
                        );
                      }}
                    </Index>
                  </div>
                );
              }}
            </For>
            <Show when={rect(range())}>
              {(box) => (
                <div
                  class="pointer-events-none absolute z-10 border-[1.5px] border-accent"
                  style={box()}
                >
                  <div
                    class="pointer-events-auto absolute right-[-4px] bottom-[-4px] size-2 cursor-crosshair border border-bg bg-accent"
                    title={t("Drag to fill")}
                    onPointerDown={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setFillTarget(range());
                    }}
                  />
                </div>
              )}
            </Show>
            <Show when={fillTarget() && rect(fillTarget() as CellRange)}>
              {(box) => (
                <div
                  class="pointer-events-none absolute z-10 border border-dashed border-accent"
                  style={box()}
                />
              )}
            </Show>
            <Show when={editing()}>
              {(current) => (
                <Show
                  when={rect({
                    top: current().row,
                    bottom: current().row,
                    left: current().col,
                    right: current().col,
                  })}
                >
                  {(box) => (
                    <input
                      {...NO_TEXT_ASSIST}
                      ref={editor}
                      class="absolute z-30 border-[1.5px] border-accent bg-elev-2 px-1.5 text-row text-text outline-none"
                      style={box()}
                      aria-label={t("Edit {cell}", {
                        cell: cellName(current().row, current().col),
                      })}
                      value={current().text}
                      onInput={(event) =>
                        setEditing({ ...current(), text: event.currentTarget.value })
                      }
                      onKeyDown={onEditorKeyDown}
                      onBlur={(event) => {
                        if (event.relatedTarget instanceof HTMLInputElement) return;
                        finishEditing(0, 0);
                      }}
                    />
                  )}
                </Show>
              )}
            </Show>
          </div>
        </div>
      </RowMenu>
      <textarea
        ref={pasteSink}
        class="pointer-events-none fixed top-0 left-0 size-px opacity-0"
        aria-hidden="true"
        tabindex="-1"
        onPaste={(event) => {
          event.preventDefault();
          paste(event.clipboardData?.getData("text/plain") ?? "");
          scroller?.focus();
        }}
        onInput={(event) => {
          paste(event.currentTarget.value);
          scroller?.focus();
        }}
        onBlur={(event) => {
          event.currentTarget.value = "";
        }}
      />
    </div>
  );
}
