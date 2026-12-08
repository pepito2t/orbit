import { createEffect, createMemo, createSignal, type JSX, on } from "solid-js";
import type { MailFolderRole, MailFolderView, MailTarget, ThreadView } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { List } from "../ui/List";
import { MAILBOX_LABELS, type MailPlace, placeTarget } from "./mail";

const ROLE_ORDER: MailFolderRole[] = ["inbox", "drafts", "sent", "archive", "spam", "trash"];

interface Destination {
  target: MailTarget;
  label: string;
}

/** The folders a thread can move to: its account's special folders, then its own folders. */
export function destinations(
  thread: ThreadView,
  folders: readonly MailFolderView[],
  place: MailPlace,
): Destination[] {
  const here = placeTarget(place);
  const own = folders.filter(
    (folder) =>
      folder.account_id === thread.account_id &&
      folder.selectable &&
      !(folder.role ? folder.role === here.role : folder.name === here.folder),
  );
  const special = ROLE_ORDER.flatMap((role) =>
    own.some((folder) => folder.role === role)
      ? [{ target: { role }, label: t(MAILBOX_LABELS[role]) }]
      : [],
  );
  const mine = own
    .filter((folder) => !folder.role)
    .map((folder) => ({ target: { folder: folder.name }, label: folder.display }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }));
  return [...special, ...mine];
}

/** "Move to…": type to filter, ↓ goes to the list (↑/↓, j/k), Enter moves. */
export function MailMoveDialog(props: {
  thread: ThreadView | null;
  folders: readonly MailFolderView[];
  place: MailPlace;
  onClose: () => void;
  onMove: (thread: ThreadView, target: MailTarget, label: string) => void;
}): JSX.Element {
  const [query, setQuery] = createSignal("");
  const [index, setIndex] = createSignal(0);
  createEffect(
    on(
      () => props.thread,
      () => {
        setQuery("");
        setIndex(0);
      },
    ),
  );
  const items = createMemo(() => {
    const thread = props.thread;
    if (!thread) return [];
    const typed = query().trim().toLowerCase();
    return destinations(thread, props.folders, props.place).filter((entry) =>
      entry.label.toLowerCase().includes(typed),
    );
  });
  const choose = (at: number) => {
    const thread = props.thread;
    const entry = items()[at];
    if (!thread || !entry) return;
    props.onClose();
    props.onMove(thread, entry.target, entry.label);
  };
  let list: HTMLDivElement | undefined;

  return (
    <Dialog
      open={props.thread !== null}
      onOpenChange={(open) => !open && props.onClose()}
      title={t("Move to…")}
      class="max-w-sm p-2"
    >
      <input
        {...NO_TEXT_ASSIST}
        autofocus
        aria-label={t("Folder")}
        placeholder={t("Folder")}
        value={query()}
        onInput={(event) => {
          setQuery(event.currentTarget.value);
          setIndex(0);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            list?.querySelector<HTMLElement>("[role='listbox']")?.focus();
          } else if (event.key === "Enter") {
            event.preventDefault();
            choose(index());
          }
        }}
        class="mb-1 h-8 w-full rounded-md border border-border bg-bg px-2 text-sm text-text placeholder:text-muted focus:border-accent focus:outline-none"
      />
      <div ref={list} class="h-64">
        <List
          items={items()}
          label={t("Folders")}
          rowHeight={28}
          selectedIndex={index()}
          onSelect={setIndex}
          onOpen={choose}
          empty={<p class="p-3 text-center text-sm text-muted">{t("No folder matches.")}</p>}
          renderRow={(entry, at) => (
            // biome-ignore lint/a11y: the listbox owns keys; a click moves like Enter
            <div class="w-full truncate text-sm" onClick={() => choose(at)}>
              {entry.label}
            </div>
          )}
        />
      </div>
    </Dialog>
  );
}
