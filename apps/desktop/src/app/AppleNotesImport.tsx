import { listen } from "@tauri-apps/api/event";
import ChevronRight from "lucide-solid/icons/chevron-right";
import StickyNote from "lucide-solid/icons/sticky-note";
import {
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  onMount,
  Show,
  Switch,
} from "solid-js";
import {
  type AppleNotesProgress,
  type AppleNotesImport as Imported,
  commands as ipc,
} from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { ghostButton, primaryButton, secondaryButton } from "../ui/inputs";
import { errorMessage } from "./errors";

const PROGRESS_EVENT = "apple-notes-import";

/** The "Import from Apple Notes" row of Settings › Data and its dialog (macOS only). */
export function AppleNotesImport(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <button
        type="button"
        title={t("Copies your Apple Notes into the notes folder, as Markdown files.")}
        onClick={() => setOpen(true)}
        class="-mx-2 flex h-9.5 items-center gap-2.5 rounded-key px-2 text-left text-row hover:bg-hover"
      >
        <StickyNote size={14} class="shrink-0 text-muted" aria-hidden="true" />
        <span class="flex-1 truncate">{t("Import from Apple Notes")}</span>
        <ChevronRight size={14} class="text-muted" aria-hidden="true" />
      </button>
      <Show when={open()}>
        <ImportDialog onClose={() => setOpen(false)} />
      </Show>
    </>
  );
}

function ImportDialog(props: { onClose: () => void }): JSX.Element {
  const [folder] = createResource(() => ipc.notesFolder());
  const [running, setRunning] = createSignal(false);
  const [progress, setProgress] = createSignal<AppleNotesProgress | null>(null);
  const [result, setResult] = createSignal<Imported | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const start = async () => {
    setError(null);
    setProgress(null);
    setRunning(true);
    let stopListening = () => {};
    try {
      stopListening = await listen<AppleNotesProgress>(PROGRESS_EVENT, (event) =>
        setProgress(event.payload),
      );
      setResult(await ipc.importAppleNotes());
    } catch (failure) {
      setError(errorMessage(failure, t("Couldn't import your Apple Notes.")));
    } finally {
      stopListening();
      setRunning(false);
    }
  };
  const cancel = () => void ipc.cancelAppleNotesImport();

  return (
    <Dialog
      open
      // Closing while it runs stops the import, then the dialog says what was done.
      onOpenChange={(open) => !open && (running() ? cancel() : props.onClose())}
      title={t("Import from Apple Notes")}
    >
      <Switch>
        <Match when={running()}>
          <Running progress={progress()} onCancel={cancel} />
        </Match>
        <Match when={result()}>
          {(done) => <Result result={done()} onClose={props.onClose} />}
        </Match>
        <Match when={folder.state === "ready" && folder() === null}>
          <p class="text-row text-muted">
            {t(
              "Orbit has no notes folder yet. Choose one under “On this Mac”, beside this card, then import your notes.",
            )}
          </p>
          <div class="mt-4 flex justify-end">
            <button type="button" autofocus onClick={props.onClose} class={primaryButton}>
              {t("Close")}
            </button>
          </div>
        </Match>
        <Match when={true}>
          <div class="flex flex-col gap-2.5 text-row text-muted">
            <p>
              {t(
                "Orbit copies your notes and their pictures into the “Apple Notes” folder of your notes folder, as Markdown files. Nothing changes in Apple Notes.",
              )}
            </p>
            <p>
              {t(
                "Notes opens, and your Mac asks whether Orbit may control it: choose Allow. A large library takes several minutes.",
              )}
            </p>
            <p>
              {t(
                "Not copied: locked notes, deleted notes, tags, checked boxes and attached files other than pictures. Notes already imported are skipped. If you sync Orbit, import on one Mac only.",
              )}
            </p>
            <Show when={error()}>
              {(message) => (
                <p role="alert" class="text-danger">
                  {message()}
                </p>
              )}
            </Show>
          </div>
          <div class="mt-4 flex justify-end gap-2">
            <button type="button" onClick={props.onClose} class={ghostButton}>
              {t("Cancel")}
            </button>
            <button type="button" autofocus onClick={() => void start()} class={primaryButton}>
              {error() ? t("Try again") : t("Import")}
            </button>
          </div>
        </Match>
      </Switch>
    </Dialog>
  );
}

/** Each step replaces the button that had the focus: the new step's button takes it. */
function StepButton(props: { label: string; class: string; onClick: () => void }): JSX.Element {
  let button!: HTMLButtonElement;
  onMount(() => button.focus());
  return (
    <button ref={button} type="button" onClick={() => props.onClick()} class={props.class}>
      {props.label}
    </button>
  );
}

function Running(props: {
  progress: AppleNotesProgress | null;
  onCancel: () => void;
}): JSX.Element {
  const percent = () => {
    const now = props.progress;
    return now ? Math.round((now.done / Math.max(now.total, 1)) * 100) : undefined;
  };
  return (
    <div class="flex flex-col gap-2.5 text-row text-muted">
      <p role="status">
        {props.progress ? t("Importing your notes…") : t("Reading the list of your notes…")}
      </p>
      <div
        role="progressbar"
        aria-label={t("Import from Apple Notes")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent()}
        class="h-1.5 overflow-hidden rounded-full bg-hover"
      >
        <div class="h-full rounded-full bg-accent" style={{ width: `${percent() ?? 0}%` }} />
      </div>
      <div class="mt-1.5 flex items-center justify-between">
        <span class="font-mono text-mono">
          <Show when={props.progress}>{(now) => `${now().done} / ${now().total}`}</Show>
        </span>
        <StepButton label={t("Cancel")} class={secondaryButton} onClick={props.onCancel} />
      </div>
    </div>
  );
}

function Result(props: { result: Imported; onClose: () => void }): JSX.Element {
  const counts = () =>
    [
      [t("Already imported"), props.result.already],
      [t("Locked, left in Apple Notes"), props.result.locked],
      [t("Recently deleted, left out"), props.result.deleted],
    ] as const;
  return (
    <div class="flex flex-col gap-2.5 text-row">
      <p role="status" class="font-medium">
        {props.result.cancelled ? `${t("Import stopped.")} ` : ""}
        {t("Notes imported: {count}", { count: props.result.imported })}
      </p>
      <ul class="flex flex-col gap-1 text-muted">
        <For each={counts().filter(([, count]) => count > 0)}>
          {([label, count]) => (
            <li class="flex justify-between gap-4">
              <span>{label}</span>
              <span class="font-mono text-mono">{count}</span>
            </li>
          )}
        </For>
      </ul>
      <Names
        title={t("Couldn't be imported; importing again retries them:")}
        names={props.result.failed}
      />
      <Names
        title={t("Imported, but some attachments may have stayed in Apple Notes:")}
        names={props.result.incomplete}
      />
      <div class="mt-1.5 flex justify-end">
        <StepButton label={t("Done")} class={primaryButton} onClick={props.onClose} />
      </div>
    </div>
  );
}

function Names(props: { title: string; names: readonly string[] }): JSX.Element {
  return (
    <Show when={props.names.length > 0}>
      <div>
        <p class="text-muted">{props.title}</p>
        <ul
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a list that scrolls must be reachable by keyboard
          tabindex={0}
          aria-label={props.title}
          class="mt-1 max-h-32 overflow-y-auto"
        >
          <For each={props.names}>
            {(name) => <li class="truncate">{name || t("Untitled")}</li>}
          </For>
        </ul>
      </div>
    </Show>
  );
}
