import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ArrowDownUp from "lucide-solid/icons/arrow-up-down";
import Check from "lucide-solid/icons/check";
import LayoutGrid from "lucide-solid/icons/layout-grid";
import Plus from "lucide-solid/icons/plus";
import Rows3 from "lucide-solid/icons/rows-3";
import Table from "lucide-solid/icons/table";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  on,
  Show,
  Switch,
} from "solid-js";
import { commands, type NoteRow, type PlainFileText } from "../bindings";
import { t } from "../i18n";
import { ErrorState, SkeletonRows } from "../ui/Feedback";
import { menuContent, menuItem, primaryButton } from "../ui/inputs";
import { RowMenu } from "../ui/RowMenu";
import { BaseCards } from "./BaseCards";
import { BaseFilters, headerButton } from "./BaseFilters";
import { BaseTable, usePropertyLabel } from "./BaseTable";
import {
  addView,
  columnsOf,
  groupBy,
  removeView,
  renameView,
  setViewType,
  sortBy,
} from "./base-edit";
import { type BaseFile, type NoteRecord, parseBase, runView, serializeBase } from "./base-file";
import { dataVersion, loadState, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import type { FileViewProps } from "./FileView";
import { parseProperties } from "./front-matter";
import { NameDialog } from "./NameDialog";
import { isConflict, keepCopyBeside } from "./plain-files";
import { showError, showToast } from "./state";

const tabButton =
  "flex h-6.5 items-center gap-1.5 rounded-key px-2.5 text-row text-muted hover:text-text aria-pressed:bg-elev-2 aria-pressed:font-medium aria-pressed:text-text aria-pressed:shadow-card aria-pressed:ring-1 aria-pressed:ring-border";

function toRecord(row: NoteRow): NoteRecord {
  return {
    id: row.id,
    path: row.path,
    yaml: row.properties,
    properties: parseProperties(row.properties),
    modifiedMs: row.modified_ms ?? 0,
    createdMs: row.created_ms ?? null,
    size: row.size ?? 0,
  };
}

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** A base given as text rather than read from `path`: a ```base block of a note. */
export interface BaseSource {
  text: string;
  save: (text: string) => void;
}

/** A `.base` file: its views over the folder's notes, edited in place and saved to the file. */
export function BaseView(
  props: FileViewProps & { embedded?: boolean; view?: string; source?: BaseSource },
): JSX.Element {
  const [file, { refetch: reloadFile }] = createResource(
    () => ({
      vault: props.vault,
      path: props.path,
      inline: props.source?.text,
      version: dataVersion(),
    }),
    ({ vault, path, inline }): Promise<PlainFileText> =>
      inline === undefined
        ? commands.readPlainFile(vault, path)
        : Promise.resolve({ text: inline, modified_ms: 0 }),
  );
  const [rows, { mutate: setRows, refetch: reloadRows }] = createResource(
    () => ({ vault: props.vault, version: dataVersion() }),
    async ({ vault }) => (await commands.noteRows(vault)).map(toRecord),
  );
  const [base, setBase] = createSignal<BaseFile | null>(null);
  const [parseError, setParseError] = createSignal<string | null>(null);
  const [viewIndex, setViewIndex] = createSignal(0);
  const [naming, setNaming] = createSignal<null | "view" | "rename-view">(null);
  // The file time this view last read or wrote: a write elsewhere since is a conflict.
  let fileTime = 0;
  let lastText = "";
  let savesInFlight = 0;
  let startView = props.view;

  createEffect(
    on(file, (loaded) => {
      // A read that raced a queued save would bring back an older base and file time.
      if (savesInFlight > 0) return;
      if (!loaded || loaded.text === lastText) {
        if (loaded) fileTime = loaded.modified_ms ?? 0;
        return;
      }
      fileTime = loaded.modified_ms ?? 0;
      lastText = loaded.text;
      try {
        const parsed = parseBase(loaded.text);
        setBase(parsed);
        setParseError(null);
        if (startView !== undefined) {
          const at = parsed.views.findIndex((candidate) => candidate.name === startView);
          if (at >= 0) setViewIndex(at);
          startView = undefined;
        }
      } catch (error) {
        setParseError(errorMessage(error, t("This base can't be read.")));
      }
    }),
  );

  const keepEditsAside = async (text: string) => {
    try {
      const copy = await keepCopyBeside(props.vault, props.path, "base", text);
      showToast(
        t("This base changed elsewhere; your edits are in {path}.", { path: copy }),
        "error",
      );
    } catch (failure) {
      showError(failure, t("Couldn't save the base."));
    }
  };

  let saving = Promise.resolve();
  const save = (next: BaseFile) => {
    setBase(next);
    const text = serializeBase(next);
    if (props.source) {
      lastText = text;
      props.source.save(text);
      return;
    }
    savesInFlight++;
    saving = saving.then(async () => {
      try {
        fileTime = (await commands.writePlainFile(props.vault, props.path, text, fileTime)) ?? 0;
        lastText = text;
      } catch (failure) {
        if (isConflict(failure)) await keepEditsAside(text);
        else showError(failure, t("Couldn't save the base."));
        lastText = "";
        savesInFlight--;
        void reloadFile();
        return;
      }
      savesInFlight--;
    });
  };

  const view = createMemo(() => {
    const current = base();
    if (!current) return null;
    return current.views[Math.min(viewIndex(), current.views.length - 1)] ?? null;
  });
  const index = () => Math.min(viewIndex(), (base()?.views.length ?? 1) - 1);
  const result = createMemo(() => {
    const current = base();
    const shown = view();
    const notes = ready(rows);
    return current && shown && notes ? runView(current, shown, notes) : null;
  });
  const label = usePropertyLabel(() => base());

  const createNote = async (title: string) => {
    try {
      await commands.createNoteWithProperties(props.vault, folderOf(props.path), title, "");
      notifyDataChanged();
    } catch (failure) {
      showError(failure, t("Couldn't create the note."));
    }
  };
  const [newNote, setNewNote] = createSignal(false);

  const updateRow = (record: NoteRecord) =>
    setRows((current) => current?.map((row) => (row.id === record.id ? record : row)));

  return (
    <div class="flex h-full min-h-0 flex-col">
      <Show when={!props.embedded || (base()?.views.length ?? 0) > 1}>
        <header class="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
          <RowMenu
            class="flex min-w-0 items-center gap-0.5 rounded-tile bg-hover p-0.5"
            itemsFor={(key) => {
              const at = Number(key);
              return [
                [
                  {
                    label: t("Rename view"),
                    run: () => {
                      setViewIndex(at);
                      setNaming("rename-view");
                    },
                  },
                  {
                    label:
                      base()?.views[at]?.type === "cards" ? t("Show as table") : t("Show as cards"),
                    run: () => {
                      const current = base();
                      if (current)
                        save(
                          setViewType(
                            current,
                            at,
                            current.views[at]?.type === "cards" ? "table" : "cards",
                          ),
                        );
                    },
                  },
                ],
                (base()?.views.length ?? 0) > 1
                  ? [
                      {
                        label: t("Delete view"),
                        danger: true,
                        run: () => {
                          const current = base();
                          if (!current) return;
                          setViewIndex(0);
                          save(removeView(current, at));
                        },
                      },
                    ]
                  : [],
              ];
            }}
          >
            <For each={base()?.views ?? []}>
              {(shown, at) => (
                <button
                  type="button"
                  data-row-key={String(at())}
                  aria-pressed={at() === index()}
                  title={t("Right-click for the view's options")}
                  onClick={() => setViewIndex(at())}
                  class={tabButton}
                >
                  <Show when={shown.type === "cards"} fallback={<Table size={14} />}>
                    <LayoutGrid size={14} />
                  </Show>
                  <span class="truncate">{shown.name || t("View")}</span>
                </button>
              )}
            </For>
          </RowMenu>
          <button
            type="button"
            aria-label={t("Add a view")}
            title={t("Add a view")}
            onClick={() => setNaming("view")}
            class={`${headerButton} px-1.5`}
          >
            <Plus size={14} />
          </button>
          <Show when={base() && view()}>
            <div class="ml-auto flex items-center gap-1">
              <BaseFilters
                base={base() as BaseFile}
                index={index()}
                properties={rows() ?? []}
                label={label}
                onChange={save}
              />
              <SortMenu base={base() as BaseFile} index={index()} label={label} onChange={save} />
              <GroupMenu base={base() as BaseFile} index={index()} label={label} onChange={save} />
            </div>
          </Show>
          <button type="button" onClick={() => setNewNote(true)} class={`${primaryButton} ml-2`}>
            {t("New note")}
          </button>
        </header>
      </Show>
      <div class="min-h-0 flex-1 overflow-auto">
        <Switch>
          <Match when={parseError()}>
            {(message) => <ErrorState message={message()} onRetry={() => void reloadFile()} />}
          </Match>
          <Match when={loadState(file, reloadFile).error ?? loadState(rows, reloadRows).error}>
            {(message) => (
              <ErrorState
                message={message()}
                onRetry={() => {
                  void reloadFile();
                  void reloadRows();
                }}
              />
            )}
          </Match>
          <Match when={!result()}>
            <SkeletonRows label={t("Notes")} />
          </Match>
          <Match when={view()?.type === "cards"}>
            <BaseCards
              base={base() as BaseFile}
              index={index()}
              result={result() ?? { groups: [], count: 0, unsupported: [] }}
              label={label}
            />
          </Match>
          <Match when={base() && result()}>
            <BaseTable
              base={base() as BaseFile}
              index={index()}
              result={result() ?? { groups: [], count: 0, unsupported: [] }}
              notes={rows() ?? []}
              label={label}
              focused={props.focused}
              onChange={save}
              onRowChange={updateRow}
              onNewNote={() => setNewNote(true)}
            />
          </Match>
        </Switch>
      </div>
      <Show when={result()?.unsupported.length}>
        <p class="shrink-0 border-t border-border px-3 py-1.5 text-meta text-muted">
          {t("Some filters use what Orbit doesn't read yet; their notes are left out: {filters}", {
            filters: result()?.unsupported.join(" · ") ?? "",
          })}
        </p>
      </Show>
      <NameDialog
        open={naming() !== null}
        title={naming() === "view" ? t("New view") : t("Rename view")}
        initial={naming() === "rename-view" ? (view()?.name ?? "") : t("Table")}
        onClose={() => setNaming(null)}
        onSubmit={(name) => {
          const current = base();
          if (!current) return;
          if (naming() === "view") {
            save(addView(current, "table", name));
            setViewIndex(current.views.length);
          } else {
            save(renameView(current, index(), name));
          }
        }}
      />
      <NameDialog
        open={newNote()}
        title={t("New note")}
        initial=""
        onClose={() => setNewNote(false)}
        onSubmit={(title) => void createNote(title)}
      />
    </div>
  );
}

function SortMenu(props: {
  base: BaseFile;
  index: number;
  label: (id: string) => string;
  onChange: (base: BaseFile) => void;
}): JSX.Element {
  const view = () => props.base.views[props.index];
  const directionOf = (id: string) =>
    (view()?.sort ?? []).find((sort) => sort.property === id || sort.property === `note.${id}`)
      ?.direction ?? null;
  const sorted = () => (view()?.sort ?? []).length > 0;
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger class={headerButton} aria-label={t("Sort")}>
        <ArrowDownUp size={14} />
        {sorted() ? t("Sorted") : t("Sort")}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={menuContent}>
          <For each={columnsOf(view() ?? { type: "table", name: "" })}>
            {(id) => (
              <DropdownMenu.Item
                class={menuItem}
                closeOnSelect={false}
                onSelect={() => {
                  const now = directionOf(id);
                  const next = now === null ? "ASC" : now === "ASC" ? "DESC" : null;
                  props.onChange(sortBy(props.base, props.index, id, next));
                }}
              >
                <span class="flex-1 truncate">{props.label(id)}</span>
                <span class="text-meta text-muted">
                  {directionOf(id) === "ASC"
                    ? t("A → Z")
                    : directionOf(id) === "DESC"
                      ? t("Z → A")
                      : ""}
                </span>
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

function GroupMenu(props: {
  base: BaseFile;
  index: number;
  label: (id: string) => string;
  onChange: (base: BaseFile) => void;
}): JSX.Element {
  const view = () => props.base.views[props.index];
  const grouped = () => {
    const property = view()?.groupBy?.property;
    return property ? property.replace(/^note\./, "") : null;
  };
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger class={headerButton} aria-label={t("Group by")}>
        <Rows3 size={14} />
        {grouped() ? props.label(grouped() as string) : t("Group")}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={menuContent}>
          <DropdownMenu.Item
            class={menuItem}
            onSelect={() => props.onChange(groupBy(props.base, props.index, null))}
          >
            <span class="flex-1">{t("No groups")}</span>
            <Show when={grouped() === null}>
              <Check size={14} class="text-accent" />
            </Show>
          </DropdownMenu.Item>
          <For each={columnsOf(view() ?? { type: "table", name: "" })}>
            {(id) => (
              <DropdownMenu.Item
                class={menuItem}
                onSelect={() => props.onChange(groupBy(props.base, props.index, id))}
              >
                <span class="flex-1 truncate">{props.label(id)}</span>
                <Show when={grouped() === id}>
                  <Check size={14} class="text-accent" />
                </Show>
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}
