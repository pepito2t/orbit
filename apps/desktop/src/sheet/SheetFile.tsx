import { createEffect, createResource, createSignal, type JSX, onCleanup, Show } from "solid-js";
import { dataVersion, ready } from "../app/blocks";
import type { FileViewProps } from "../app/FileView";
import { pendingSaves } from "../app/pending-saves";
import { fileTitle } from "../app/plain-files";
import { showError, showToast } from "../app/state";
import { commands } from "../bindings";
import { t } from "../i18n";
import { ErrorState, SkeletonRows } from "../ui/Feedback";
import { SheetView } from "./SheetView";

const SAVE_DELAY_MS = 400;

function isConflict(failure: unknown): boolean {
  return (
    typeof failure === "object" &&
    failure !== null &&
    "kind" in failure &&
    failure.kind === "Conflict"
  );
}

/** A `.csv` file of the notes folder or a vault, opened as a sheet; edits are saved to the file. */
export function SheetFile(props: FileViewProps): JSX.Element {
  const [file, { refetch }] = createResource(
    () => ({ vault: props.vault, path: props.path, version: dataVersion() }),
    ({ vault, path }) => commands.readPlainFile(vault, path),
  );
  let modified: number | null = null;
  let unsaved: string | null = null;
  // True from an edit until it is on disk: rereads meanwhile must not replace the grid or its base time.
  let pending = false;
  let writing: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const [text, setText] = createSignal<string | null>(null);

  createEffect(() => {
    const current = ready(file);
    if (!current || pending) return;
    modified = current.modified_ms;
    setText(current.text);
  });

  const write = async () => {
    const next = unsaved;
    if (next === null) return;
    unsaved = null;
    try {
      modified = await commands.writePlainFile(props.vault, props.path, next, modified);
    } catch (failure) {
      if (isConflict(failure)) {
        await keepAsCopy(unsaved ?? next);
        unsaved = null;
        pending = false;
        void refetch();
      } else {
        // The grid keeps the edits and the next edit, close or quit writes them again.
        showError(failure, t("Couldn't save this sheet."));
        unsaved ??= next;
        pendingSaves.add(flush);
      }
    } finally {
      if (unsaved === null) pending = false;
    }
  };
  // Writes run one after another, so each one is checked against the time the previous one left.
  const save = () => {
    timer = undefined;
    pendingSaves.delete(flush);
    writing = writing.then(write);
  };
  const flush = () => {
    clearTimeout(timer);
    save();
    return writing;
  };

  // The file changed elsewhere: theirs stays, ours goes to a copy beside it, so neither is lost.
  const keepAsCopy = async (text: string) => {
    const folder = props.path.includes("/") ? props.path.slice(0, props.path.lastIndexOf("/")) : "";
    try {
      const copy = await commands.createPlainFile(
        props.vault,
        folder,
        t("{title} (my edits)", { title: fileTitle(props.path) }),
        "csv",
        text,
      );
      showToast(
        t("This sheet changed elsewhere; your edits are in {path}.", { path: copy }),
        "error",
      );
    } catch (failure) {
      showError(failure, t("Couldn't save this sheet."));
    }
  };

  const onChange = (next: string) => {
    unsaved = next;
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_DELAY_MS);
    pendingSaves.add(flush);
  };
  onCleanup(() => {
    if (unsaved !== null) {
      clearTimeout(timer);
      save();
    }
  });

  return (
    <Show
      when={text() !== null}
      fallback={
        <Show when={file.error} fallback={<SkeletonRows label={t("Loading the sheet")} />}>
          <ErrorState message={t("Couldn't open this sheet.")} onRetry={() => void refetch()} />
        </Show>
      }
    >
      <SheetView
        text={text() ?? ""}
        onChange={onChange}
        widthsKey={`${props.vault}:${props.path}`}
      />
    </Show>
  );
}
