import { createSignal, For, type JSX, Show } from "solid-js";
import type { HandedFile } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { fileSize } from "./drop";
import { showError } from "./state";

interface PendingFiles {
  pending: () => HandedFile[] | null;
  review: (handed: Promise<HandedFile[]>) => Promise<void>;
  close: () => void;
}

/** Files picked or dropped on a chat, held until the user confirms them in the preview. */
export function createPendingFiles(): PendingFiles {
  const [pending, setPending] = createSignal<HandedFile[] | null>(null);
  const review = async (handed: Promise<HandedFile[]>) => {
    try {
      const files = await handed;
      if (files.length > 0) setPending(files);
    } catch (failure) {
      showError(failure, t("Couldn't send the file."));
    }
  };
  return { pending, review, close: () => setPending(null) };
}

interface AttachmentPreviewProps {
  files: HandedFile[] | null;
  chatName: string;
  caption: string;
  /** An earlier send is still going. */
  sending: boolean;
  onSend: (files: HandedFile[]) => void;
  onCancel: () => void;
}

export function AttachmentPreview(props: AttachmentPreviewProps): JSX.Element {
  const send = () => {
    const files = props.files;
    if (files) props.onSend(files);
  };
  return (
    <Dialog
      open={props.files !== null}
      onOpenChange={(open) => !open && props.onCancel()}
      title={t("Send to {name}", { name: props.chatName })}
    >
      <div class="flex flex-col gap-3">
        <ul aria-label={t("Files")} class="flex max-h-60 flex-col gap-1 overflow-y-auto">
          <For each={props.files ?? []}>
            {(file) => (
              <li class="flex flex-col">
                <div class="flex justify-between gap-3">
                  <span class="truncate text-text">{file.name}</span>
                  <span class="shrink-0 text-muted">
                    {file.size === null ? "" : fileSize(file.size)}
                  </span>
                </div>
                <Show when={file.keeps_metadata}>
                  <span class="text-xs text-danger">
                    {t("Keeps its location and camera details")}
                  </span>
                </Show>
              </li>
            )}
          </For>
        </ul>
        <Show when={props.caption}>
          {(caption) => (
            <p class="break-words whitespace-pre-wrap text-text">
              <span class="text-muted">{t("Caption:")}</span> {caption()}
            </p>
          )}
        </Show>
        <p class="text-xs text-muted">
          {t(
            "Location and camera details are removed from JPEG, PNG, HEIC and WebP pictures. Videos, TIFF pictures and other files are sent as they are.",
          )}
        </p>
        <div class="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => props.onCancel()}
            class="h-8 rounded-md border border-border px-3 text-muted hover:text-text"
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            autofocus
            disabled={props.sending}
            onClick={send}
            class="h-8 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-50"
          >
            {t("Send")}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
