import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ArrowDown from "lucide-solid/icons/arrow-down";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Plus from "lucide-solid/icons/plus";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { Chip } from "../ui/Chip";
import { checkbox, menuContent, menuItem, NO_TEXT_ASSIST } from "../ui/inputs";
import { OpenUrlButton } from "../ui/OpenUrlButton";
import { ResizeHandle } from "../ui/ResizeHandle";
import { RowMenu } from "../ui/RowMenu";
import {
  addColumn,
  columnsOf,
  columnWidth,
  groupBy,
  hideColumn,
  moveColumn,
  propertyLabel,
  setColumnWidth,
  sortBy,
} from "./base-edit";
import {
  type BaseFile,
  type BaseResult,
  FILE_PROPERTIES,
  isFileProperty,
  knownProperties,
  type NoteRecord,
  propertyId,
  propertyValue,
} from "./base-file";
import { notifyDataChanged } from "./blocks";
import {
  displayValue,
  inferType,
  type PropertyType,
  type PropertyValue,
  parseProperties,
  setProperty,
  valueFromInput,
} from "./front-matter";
import { NameDialog } from "./NameDialog";
import { openBlock, showError } from "./state";

const NAME_WIDTH = 260;
const COLUMN_WIDTH = 170;
const WIDTH_RANGE = { min: 80, max: 800 };

export function fileLabels(): Record<string, string> {
  return {
    "file.name": t("Name"),
    "file.basename": t("Name"),
    "file.folder": t("Folder"),
    "file.path": t("Path"),
    "file.mtime": t("Modified"),
    "file.ctime": t("Created"),
    "file.size": t("Size"),
    "file.tags": t("Tags"),
    "file.ext": t("Extension"),
    "file.links": t("Links"),
  };
}

export function usePropertyLabel(base: () => BaseFile | null): (id: string) => string {
  return (id) => {
    const current = base();
    return current ? propertyLabel(current, id, fileLabels()) : (fileLabels()[id] ?? id);
  };
}

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const DATETIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function shownText(value: unknown, type: PropertyType): string {
  if (value instanceof Date) return DATETIME_FORMAT.format(value);
  if (typeof value === "string" && (type === "date" || type === "datetime")) {
    const date = new Date(type === "date" ? `${value}T00:00:00` : value);
    if (!Number.isNaN(date.getTime())) {
      return (type === "date" ? DATE_FORMAT : DATETIME_FORMAT).format(date);
    }
  }
  if (typeof value === "number" && type === "number") return value.toLocaleString();
  return displayValue(value as PropertyValue);
}

interface Cell {
  row: string;
  column: string;
}

/** The base's table: resizable, movable columns, cells edited in place into the notes' front matter. */
export function BaseTable(props: {
  base: BaseFile;
  index: number;
  result: BaseResult;
  notes: readonly NoteRecord[];
  label: (id: string) => string;
  focused: boolean;
  onChange: (base: BaseFile) => void;
  onRowChange: (note: NoteRecord) => void;
  onNewNote: () => void;
}): JSX.Element {
  const view = () => props.base.views[props.index] ?? { type: "table", name: "" };
  const columns = () => columnsOf(view());
  const rows = createMemo(() => props.result.groups.flatMap((group) => group.notes));
  const types = createMemo(() => {
    const byColumn = new Map<string, PropertyType>();
    for (const column of columns()) {
      if (isFileProperty(column)) continue;
      byColumn.set(column, inferType(props.notes.map((note) => note.properties[column] ?? null)));
    }
    return byColumn;
  });
  const typeOf = (column: string): PropertyType => types().get(column) ?? "text";
  const suggestions = (column: string) => {
    const values = new Set<string>();
    for (const note of props.notes) {
      const value = note.properties[column];
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== null && item !== undefined && item !== "") values.add(displayValue(item));
      }
    }
    return [...values].sort((a, b) => a.localeCompare(b)).slice(0, 200);
  };

  // While a column edge is dragged, its width lives here; the file is written once it settles.
  const [dragWidths, setDragWidths] = createSignal<Record<string, number>>({});
  let widthTimer: ReturnType<typeof setTimeout> | undefined;
  const widthOf = (column: string) =>
    dragWidths()[column] ??
    columnWidth(view(), column, column === "file.name" ? NAME_WIDTH : COLUMN_WIDTH);
  const resize = (column: string, width: number) => {
    setDragWidths((current) => ({ ...current, [column]: width }));
    clearTimeout(widthTimer);
    // The user may switch views before the timer fires: the widths belong to this one.
    const index = props.index;
    widthTimer = setTimeout(() => {
      let next = props.base;
      for (const [id, size] of Object.entries(dragWidths()))
        next = setColumnWidth(next, index, id, size);
      setDragWidths({});
      props.onChange(next);
    }, 500);
  };

  const [active, setActive] = createSignal<Cell | null>(null);
  const [editing, setEditing] = createSignal<{ cell: Cell; draft: string; initial: string } | null>(
    null,
  );
  const [dragged, setDragged] = createSignal<string | null>(null);
  const [newColumn, setNewColumn] = createSignal(false);
  let grid: HTMLDivElement | undefined;

  const note = (id: string) => props.notes.find((candidate) => candidate.id === id);
  // One note write at a time, so a later edit never lands before an earlier one.
  let writing = Promise.resolve();
  const editable = (column: string) => !isFileProperty(column) && !column.startsWith("formula.");

  const write = async (record: NoteRecord, column: string, value: PropertyValue | undefined) => {
    const yaml = setProperty(record.yaml, column, value);
    if (yaml === record.yaml) return;
    props.onRowChange({ ...record, yaml, properties: parseProperties(yaml) });
    writing = writing.then(async () => {
      try {
        await commands.setNoteProperties(record.id, yaml);
      } catch (failure) {
        showError(failure, t("Couldn't save the property."));
        notifyDataChanged();
      }
    });
    await writing;
  };

  const commit = () => {
    const current = editing();
    setEditing(null);
    grid?.focus();
    if (!current || current.draft === current.initial) return;
    const record = note(current.cell.row);
    if (!record) return;
    void write(
      record,
      current.cell.column,
      valueFromInput(typeOf(current.cell.column), current.draft),
    );
  };

  const startEditing = (cell: Cell, draft?: string) => {
    const record = note(cell.row);
    if (!record || !editable(cell.column)) return;
    if (typeOf(cell.column) === "checkbox") {
      void write(record, cell.column, record.properties[cell.column] !== true);
      return;
    }
    const value = record.properties[cell.column] ?? null;
    const raw = Array.isArray(value) ? value.map(String).join(", ") : displayValue(value);
    setEditing({ cell, draft: draft ?? raw, initial: raw });
  };

  const openNote = (id: string, beside = false) => openBlock(id, beside);
  const openLink = (target: string, beside: boolean) => {
    const name = target
      .replace(/^\[\[|\]\]$/g, "")
      .split("|")[0]
      ?.toLowerCase();
    const found = props.notes.find(
      (candidate) => (propertyValue(candidate, "file.name") as string).toLowerCase() === name,
    );
    if (found) openNote(found.id, beside);
  };

  const move = (rowStep: number, columnStep: number) => {
    const list = rows();
    const cols = columns();
    const current = active() ?? (list[0] && cols[0] ? { row: list[0].id, column: cols[0] } : null);
    if (!current) return;
    const rowAt = Math.max(
      0,
      list.findIndex((row) => row.id === current.row),
    );
    const columnAt = Math.max(0, cols.indexOf(current.column));
    const nextRow = list[Math.min(list.length - 1, Math.max(0, rowAt + rowStep))];
    const nextColumn = cols[Math.min(cols.length - 1, Math.max(0, columnAt + columnStep))];
    if (nextRow && nextColumn) {
      setActive({ row: nextRow.id, column: nextColumn });
      grid
        ?.querySelector(`[data-cell="${nextRow.id}|${CSS.escape(nextColumn)}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // Keys from a menu portalled out of the grid still bubble here through Solid's tree.
    if (editing() || event.target !== grid) return;
    const cell = active();
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(1, 0),
      ArrowUp: () => move(-1, 0),
      ArrowRight: () => move(0, 1),
      ArrowLeft: () => move(0, -1),
      Tab: () => move(0, event.shiftKey ? -1 : 1),
      Home: () => move(0, -columns().length),
      End: () => move(0, columns().length),
      Enter: () => {
        if (!cell) return move(0, 0);
        if (cell.column === "file.name") openNote(cell.row, event.metaKey || event.ctrlKey);
        else startEditing(cell);
      },
      F2: () => cell && startEditing(cell),
      " ": () => cell && typeOf(cell.column) === "checkbox" && startEditing(cell),
      Backspace: () => {
        const record = cell && note(cell.row);
        if (record && cell && editable(cell.column)) void write(record, cell.column, null);
      },
      Escape: () => setActive(null),
    };
    const action = keys[event.key];
    if (action) {
      event.preventDefault();
      event.stopPropagation();
      action();
      return;
    }
    if (cell && event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (editable(cell.column) && typeOf(cell.column) !== "checkbox") {
        event.preventDefault();
        const typed = typeOf(cell.column);
        startEditing(cell, typed === "date" || typed === "datetime" ? undefined : event.key);
      }
    }
  };

  const hidden = () => {
    const shown = new Set(columns());
    return {
      file: FILE_PROPERTIES.filter((id) => !shown.has(id)),
      note: knownProperties(props.notes).filter((id) => !shown.has(id)),
    };
  };

  const sortOf = (column: string) =>
    (view().sort ?? []).find((sort) => propertyId(sort.property) === column)?.direction;

  const columnMenu = (column: string) => {
    const cols = columns();
    const at = cols.indexOf(column);
    return [
      [
        {
          label: t("Sort A → Z"),
          run: () => props.onChange(sortBy(props.base, props.index, column, "ASC")),
        },
        {
          label: t("Sort Z → A"),
          run: () => props.onChange(sortBy(props.base, props.index, column, "DESC")),
        },
        {
          label: t("Group by this property"),
          run: () => props.onChange(groupBy(props.base, props.index, column)),
        },
      ],
      [
        ...(at > 0
          ? [
              {
                label: t("Move left"),
                run: () =>
                  props.onChange(
                    moveColumn(props.base, props.index, column, cols[at - 1] ?? column),
                  ),
              },
            ]
          : []),
        ...(at < cols.length - 1
          ? [
              {
                label: t("Move right"),
                run: () =>
                  props.onChange(
                    moveColumn(props.base, props.index, column, cols[at + 1] ?? column),
                  ),
              },
            ]
          : []),
        ...(cols.length > 1
          ? [
              {
                label: t("Hide column"),
                run: () => props.onChange(hideColumn(props.base, props.index, column)),
              },
            ]
          : []),
      ],
    ];
  };

  const rowMenu = (id: string) => [
    [
      { label: t("Open"), run: () => openNote(id) },
      { label: t("Open in a new split"), run: () => openNote(id, true) },
    ],
  ];

  const totalWidth = () => columns().reduce((sum, column) => sum + widthOf(column), 40);
  const span = () => columns().length + 1;

  return (
    <RowMenu
      class="block min-w-max pb-8"
      itemsFor={(key) =>
        key.startsWith("col:")
          ? columnMenu(key.slice(4))
          : key.startsWith("row:")
            ? rowMenu(key.slice(4))
            : []
      }
    >
      {/* biome-ignore lint/a11y/useSemanticElements: a <table> cannot take the grid's focus and keys; the cells stay a table inside */}
      <div
        ref={grid}
        role="grid"
        tabIndex={0}
        aria-label={view().name || t("Table")}
        onKeyDown={onKeyDown}
        class="w-max outline-none"
      >
        <table class="table-fixed border-collapse text-row" style={{ width: `${totalWidth()}px` }}>
          <colgroup>
            <For each={columns()}>
              {(column) => <col style={{ width: `${widthOf(column)}px` }} />}
            </For>
            <col style={{ width: "40px" }} />
          </colgroup>
          <thead class="sticky top-0 z-20 bg-bg">
            <tr class="border-b border-border">
              <For each={columns()}>
                {(column) => (
                  <th
                    scope="col"
                    data-row-key={`col:${column}`}
                    draggable="true"
                    onDragStart={(event) => {
                      setDragged(column);
                      event.dataTransfer?.setData("text/plain", column);
                    }}
                    onDragOver={(event) => {
                      if (dragged()) event.preventDefault();
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const from = dragged();
                      setDragged(null);
                      if (from && from !== column)
                        props.onChange(moveColumn(props.base, props.index, from, column));
                    }}
                    onDragEnd={() => setDragged(null)}
                    title={t("Drag to move, right-click for more")}
                    class="relative h-8 cursor-grab border-r border-border px-2 text-left text-meta font-medium text-muted hover:bg-hover"
                    classList={{ "opacity-50": dragged() === column }}
                  >
                    <span class="flex min-w-0 items-center gap-1">
                      <span class="truncate">{props.label(column)}</span>
                      <Show when={sortOf(column)}>
                        {(direction) =>
                          direction() === "ASC" ? (
                            <ArrowUp size={12} class="shrink-0" />
                          ) : (
                            <ArrowDown size={12} class="shrink-0" />
                          )
                        }
                      </Show>
                    </span>
                    <ResizeHandle
                      width={widthOf(column)}
                      initial={column === "file.name" ? NAME_WIDTH : COLUMN_WIDTH}
                      {...WIDTH_RANGE}
                      onChange={(width) => resize(column, width)}
                    />
                  </th>
                )}
              </For>
              <th scope="col" class="h-8 p-0">
                <AddColumnMenu
                  hidden={hidden()}
                  label={props.label}
                  onAdd={(id) => props.onChange(addColumn(props.base, props.index, id))}
                  onNew={() => setNewColumn(true)}
                />
              </th>
            </tr>
          </thead>
          <For each={props.result.groups}>
            {(group) => (
              <tbody>
                <Show when={view().groupBy}>
                  <tr>
                    <td colSpan={span()} class="h-8 px-3 pt-2 text-meta font-medium text-muted">
                      <span class="flex items-center gap-2">
                        <span class="size-1.5 rounded-full bg-text-muted" />
                        <span>
                          {group.value === null
                            ? t("No value")
                            : shownText(
                                group.value,
                                typeOf(propertyId(view().groupBy?.property ?? "")),
                              )}
                        </span>
                        <span class="text-faint">{group.notes.length}</span>
                      </span>
                    </td>
                  </tr>
                </Show>
                <For each={group.notes}>
                  {(record) => (
                    <tr
                      data-row-key={`row:${record.id}`}
                      class="border-b border-border hover:bg-hover"
                    >
                      <For each={columns()}>
                        {(column) => {
                          const cell = { row: record.id, column };
                          const isActive = () =>
                            active()?.row === record.id && active()?.column === column;
                          const isEditing = () =>
                            editing()?.cell.row === record.id && editing()?.cell.column === column;
                          const value = () =>
                            isFileProperty(column)
                              ? propertyValue(record, column)
                              : (record.properties[column] ?? null);
                          return (
                            // biome-ignore lint/a11y/useKeyWithClickEvents: the grid handles the keys of its cells
                            <td
                              data-cell={`${record.id}|${column}`}
                              data-selected={isActive() ? "" : undefined}
                              onClick={() => setActive(cell)}
                              onDblClick={() => {
                                if (column === "file.name") openNote(record.id);
                                else startEditing(cell);
                              }}
                              class="group relative h-8 overflow-hidden border-r border-border px-2"
                              classList={{
                                "outline outline-[1.5px] -outline-offset-[1.5px] outline-accent bg-selected":
                                  isActive(),
                              }}
                            >
                              <Show
                                when={isEditing()}
                                fallback={
                                  <span class="flex min-w-0 items-center">
                                    <CellValue
                                      column={column}
                                      type={typeOf(column)}
                                      value={value()}
                                      onOpen={(beside) => openNote(record.id, beside)}
                                      onOpenLink={openLink}
                                      onToggle={() => startEditing(cell)}
                                    />
                                  </span>
                                }
                              >
                                <CellEditor
                                  type={typeOf(column)}
                                  draft={editing()?.draft ?? ""}
                                  suggestions={suggestions(column)}
                                  onInput={(draft) => setEditing((now) => now && { ...now, draft })}
                                  onCommit={(step) => {
                                    commit();
                                    if (step) move(step[0], step[1]);
                                  }}
                                  onCancel={() => {
                                    setEditing(null);
                                    grid?.focus();
                                  }}
                                />
                              </Show>
                            </td>
                          );
                        }}
                      </For>
                      <td />
                    </tr>
                  )}
                </For>
              </tbody>
            )}
          </For>
        </table>
      </div>
      <button
        type="button"
        onClick={() => props.onNewNote()}
        class="flex h-8 items-center gap-2 px-3 text-row text-muted hover:bg-hover hover:text-text"
        style={{ width: `${totalWidth()}px` }}
      >
        <Plus size={14} />
        {t("New note")}
        <span class="ml-auto text-meta text-faint">
          {t("{count} notes", { count: String(props.result.count) })}
        </span>
      </button>
      <NameDialog
        open={newColumn()}
        title={t("New property")}
        initial=""
        onClose={() => setNewColumn(false)}
        onSubmit={(name) => props.onChange(addColumn(props.base, props.index, name))}
      />
    </RowMenu>
  );
}

function AddColumnMenu(props: {
  hidden: { file: string[]; note: string[] };
  label: (id: string) => string;
  onAdd: (id: string) => void;
  onNew: () => void;
}): JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        class="flex h-8 w-full items-center justify-center text-muted hover:bg-hover hover:text-text"
        aria-label={t("Add a property")}
        title={t("Add a property")}
      >
        <Plus size={14} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={`${menuContent} max-h-80 overflow-auto`}>
          <DropdownMenu.Item class={menuItem} onSelect={() => props.onNew()}>
            {t("New property…")}
          </DropdownMenu.Item>
          <For each={[props.hidden.note, props.hidden.file].filter((ids) => ids.length > 0)}>
            {(ids) => (
              <>
                <DropdownMenu.Separator class="my-1 border-border" />
                <For each={ids}>
                  {(id) => (
                    <DropdownMenu.Item class={menuItem} onSelect={() => props.onAdd(id)}>
                      {props.label(id)}
                    </DropdownMenu.Item>
                  )}
                </For>
              </>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

function CellValue(props: {
  column: string;
  type: PropertyType;
  value: unknown;
  onOpen: (beside: boolean) => void;
  onOpenLink: (target: string, beside: boolean) => void;
  onToggle: () => void;
}): JSX.Element {
  if (props.column === "file.name") {
    return (
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          props.onOpen(event.metaKey || event.ctrlKey);
        }}
        class="truncate text-left font-medium text-text hover:underline"
      >
        {String(props.value || t("Untitled"))}
      </button>
    );
  }
  if (props.type === "checkbox") {
    return (
      <input
        type="checkbox"
        class={checkbox}
        checked={props.value === true}
        aria-label={props.column}
        onClick={(event) => event.stopPropagation()}
        onChange={() => props.onToggle()}
      />
    );
  }
  if (Array.isArray(props.value)) {
    return (
      <span class="flex min-w-0 gap-1 overflow-hidden">
        <For each={props.value as PropertyValue[]}>
          {(item) => <Chip>{displayValue(item)}</Chip>}
        </For>
      </span>
    );
  }
  if (props.type === "link" && typeof props.value === "string") {
    return (
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          props.onOpenLink(props.value as string, event.metaKey || event.ctrlKey);
        }}
        class="truncate text-left text-accent hover:underline"
      >
        {displayValue(props.value)}
      </button>
    );
  }
  return (
    <>
      <span class="truncate" classList={{ "ml-auto tabular-nums": props.type === "number" }}>
        {shownText(props.value, props.type)}
      </span>
      <OpenUrlButton value={props.value} />
    </>
  );
}

let listCounter = 0;

function CellEditor(props: {
  type: PropertyType;
  draft: string;
  suggestions: string[];
  onInput: (draft: string) => void;
  onCommit: (step?: [number, number]) => void;
  onCancel: () => void;
}): JSX.Element {
  const listId = `base-values-${++listCounter}`;
  const inputType = () =>
    props.type === "date" ? "date" : props.type === "datetime" ? "datetime-local" : "text";
  return (
    <>
      <input
        ref={(element) => queueMicrotask(() => element.focus())}
        type={inputType()}
        value={props.draft}
        list={inputType() === "text" ? listId : undefined}
        inputMode={props.type === "number" ? "decimal" : undefined}
        aria-label={t("Edit the value")}
        onInput={(event) => props.onInput(event.currentTarget.value)}
        onBlur={() => props.onCommit()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") {
            event.preventDefault();
            props.onCommit([1, 0]);
          } else if (event.key === "Tab") {
            event.preventDefault();
            props.onCommit([0, event.shiftKey ? -1 : 1]);
          } else if (event.key === "Escape") {
            event.preventDefault();
            props.onCancel();
          }
        }}
        class="absolute inset-0 z-10 h-full w-full min-w-40 rounded-none border-0 bg-elev-2 px-2 text-row text-text shadow-menu outline outline-[1.5px] -outline-offset-[1.5px] outline-accent"
        {...NO_TEXT_ASSIST}
      />
      <datalist id={listId}>
        <For each={props.suggestions}>{(value) => <option value={value} />}</For>
      </datalist>
    </>
  );
}
