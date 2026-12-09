import CornerDownLeft from "lucide-solid/icons/corner-down-left";
import Search from "lucide-solid/icons/search";
import { createEffect, createSignal, createUniqueId, For, type JSX, on, Show } from "solid-js";
import { type Block, displayTitle } from "../app/blocks";
import { DriveIcon } from "../app/DriveView";
import { createDebounced, driveKey, setDriveRequest } from "../app/drive";
import { navigate } from "../app/layout";
import { updateLayout } from "../app/state";
import { RowIcon } from "../app/tasks";
import { type DriveFileView, commands as ipc } from "../bindings";
import { t } from "../i18n";
import type { Command } from "../keymap/keymap";
import { Dialog } from "../ui/Dialog";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { Shortcut } from "../ui/Shortcut";
import { fuzzyFilter } from "./fuzzy";

const BLOCK_LIMIT = 20;
const COMMAND_LIMIT = 8;
const DRIVE_LIMIT = 6;
const DRIVE_MIN_CHARS = 2;
const DRIVE_DELAY_MS = 300;

type Item =
  | { type: "command"; command: Command }
  | { type: "block"; block: Block }
  | { type: "drive"; file: DriveFileView };

interface PaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: () => readonly Command[];
  onOpenBlock: (block: Block, inNewPane: boolean) => void;
}

export function Palette(props: PaletteProps): JSX.Element {
  const [query, setQuery] = createSignal("");
  const [blocks, setBlocks] = createSignal<Block[]>([]);
  const [active, setActive] = createSignal(0);
  const [driveFiles, setDriveFiles] = createSignal<DriveFileView[]>([]);
  const listId = createUniqueId();
  let latestRequest = 0;
  let latestDriveRequest = 0;

  const visibleCommands = () =>
    fuzzyFilter(
      query(),
      props.commands().filter((command) => !command.hideInPalette && (command.when?.() ?? true)),
      (command) => command.title,
    ).slice(0, COMMAND_LIMIT);

  const items = (): Item[] => [
    ...visibleCommands().map((command): Item => ({ type: "command", command })),
    ...blocks().map((block): Item => ({ type: "block", block })),
    ...driveFiles().map((file): Item => ({ type: "drive", file })),
  ];

  // Drive is asked live, never indexed: only once the user pauses, and its failure hides nothing else.
  const driveQuery = createDebounced(() => (props.open ? query().trim() : ""), DRIVE_DELAY_MS);
  createEffect(
    on(driveQuery, (text) => {
      const request = ++latestDriveRequest;
      if (text.length < DRIVE_MIN_CHARS) {
        setDriveFiles([]);
        return;
      }
      ipc
        .driveFiles(null, "search", text)
        .then((found) => {
          if (request === latestDriveRequest) setDriveFiles(found.files.slice(0, DRIVE_LIMIT));
        })
        .catch((error: unknown) => {
          console.warn("Palette Drive search failed", error);
          if (request === latestDriveRequest) setDriveFiles([]);
        });
    }),
  );

  createEffect(
    on([() => props.open, query], ([open, text]) => {
      if (!open) return;
      setActive(0);
      const request = ++latestRequest;
      const search = text.trim()
        ? ipc.searchBlocks(text, BLOCK_LIMIT)
        : ipc.listBlocks(null, BLOCK_LIMIT);
      search
        .then((found) => {
          if (request === latestRequest) setBlocks(found);
        })
        .catch((error: unknown) => {
          console.warn("Palette block search failed", error);
          if (request === latestRequest) setBlocks([]);
        });
    }),
  );

  const close = () => {
    props.onOpenChange(false);
    setQuery("");
  };

  const choose = (item: Item | undefined, inNewPane: boolean) => {
    if (!item) return;
    const text = query();
    close();
    // Let the palette unmount and hand focus back before the action moves it again.
    setTimeout(() => {
      if (item.type === "command") item.command.run();
      else if (item.type === "drive") {
        setDriveRequest({ query: text.trim() || item.file.name, key: driveKey(item.file) });
        updateLayout((current) => navigate(current, { type: "module", module: "drive" }));
      } else props.onOpenBlock(item.block, inNewPane);
    }, 0);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const count = items().length;
    const next = event.key === "ArrowDown" || (event.ctrlKey && event.key === "n");
    const previous = event.key === "ArrowUp" || (event.ctrlKey && event.key === "p");
    if (next || previous) {
      event.preventDefault();
      if (count > 0) setActive((index) => (index + (next ? 1 : count - 1)) % count);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(items()[active()], event.shiftKey);
    }
  };

  const optionId = (index: number) => `${listId}-${index}`;

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => (open ? props.onOpenChange(true) : close())}
      title={t("Command palette")}
      bare
      class="max-w-xl overflow-hidden"
    >
      <div class="flex items-center gap-2 border-b border-border px-3">
        <Search size={16} class="text-muted" />
        <input
          {...NO_TEXT_ASSIST}
          autofocus
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={items().length > 0 ? optionId(active()) : undefined}
          aria-label={t("Search for a command or a block")}
          placeholder={t("Search for a command or a block…")}
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          class="h-12 flex-1 bg-transparent text-sm text-text placeholder:text-muted focus:outline-none"
        />
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label={t("Results")}
        class="max-h-96 overflow-y-auto p-1.5"
      >
        <Show
          when={items().length > 0}
          fallback={<p class="px-3 py-6 text-center text-muted">{t("No results")}</p>}
        >
          <For each={items()}>
            {(item, index) => (
              <>
                <Show when={item.type === "drive" && items()[index() - 1]?.type !== "drive"}>
                  <p class="px-2.5 pt-2 pb-1 text-xs font-medium text-muted">{t("Google Drive")}</p>
                </Show>
                {/* biome-ignore lint/a11y: options stay unfocusable; the combobox owns focus and keys */}
                <div
                  id={optionId(index())}
                  role="option"
                  aria-selected={index() === active()}
                  onMouseMove={() => setActive(index())}
                  onClick={(event) => choose(item, event.shiftKey)}
                  class="flex h-9 cursor-default items-center gap-2.5 rounded-md px-2.5 aria-selected:bg-elev-2"
                >
                  {item.type === "drive" ? (
                    <>
                      <DriveIcon mimeType={item.file.mime_type} />
                      <span class="truncate">{item.file.name}</span>
                      <Show when={item.file.owner}>
                        {(owner) => (
                          <span class="ml-auto shrink-0 text-xs text-muted">{owner()}</span>
                        )}
                      </Show>
                    </>
                  ) : item.type === "command" ? (
                    <>
                      <CornerDownLeft size={15} class="shrink-0 text-muted" />
                      <span class="truncate">{item.command.title}</span>
                      <Show when={item.command.keys?.[0]}>
                        {(keys) => (
                          <span class="ml-auto">
                            <Shortcut keys={keys()} />
                          </span>
                        )}
                      </Show>
                    </>
                  ) : (
                    <>
                      <RowIcon id={item.block.id} kind={item.block.kind} />
                      <span class="truncate">{displayTitle(item.block)}</span>
                    </>
                  )}
                </div>
              </>
            )}
          </For>
        </Show>
      </div>
    </Dialog>
  );
}
