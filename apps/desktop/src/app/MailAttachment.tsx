import Download from "lucide-solid/icons/download";
import ExternalLink from "lucide-solid/icons/external-link";
import { createResource, createSignal, type JSX, Match, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { type AttachmentView, commands } from "../bindings";
import { t } from "../i18n";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { iconButton, smallButton } from "../ui/inputs";
import { DRIVE_KINDS, type DriveKind } from "./drive";
import { fileSize } from "./drop";
import { errorMessage } from "./errors";
import { showError, showToast } from "./state";

const EXTENSION_KINDS: Record<string, DriveKind> = {
  csv: "sheet",
  numbers: "sheet",
  ods: "sheet",
  xls: "sheet",
  xlsx: "sheet",
  doc: "doc",
  docx: "doc",
  md: "doc",
  odt: "doc",
  pages: "doc",
  rtf: "doc",
  txt: "doc",
  key: "slides",
  odp: "slides",
  ppt: "slides",
  pptx: "slides",
  pdf: "pdf",
  gif: "image",
  heic: "image",
  jpeg: "image",
  jpg: "image",
  png: "image",
  svg: "image",
  webp: "image",
};

/** What a mail attachment is, from its file name. */
export function attachmentKind(name: string): DriveKind {
  const extension = name.includes(".") ? name.split(".").pop()?.toLowerCase() : undefined;
  return (extension && EXTENSION_KINDS[extension]) || "other";
}

/** Images every webview draws; the rest opens in the system's app. */
const PREVIEWED = /\.(?:png|jpe?g|gif|webp)$/i;

/** A file of a message: opened, previewed when it is an image, or saved to Downloads. */
export function MailAttachment(props: {
  attachment: AttachmentView;
  messageId: string;
  index: number;
}): JSX.Element {
  const name = () => props.attachment.name;
  const kind = () => DRIVE_KINDS[attachmentKind(name())];
  const previewable = () => PREVIEWED.test(name());
  const [busy, setBusy] = createSignal(false);
  const [confirming, setConfirming] = createSignal(false);
  const [previewing, setPreviewing] = createSignal(false);

  const run = async (action: () => Promise<void>, failed: string) => {
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      showError(failure, failed);
    } finally {
      setBusy(false);
    }
  };
  const download = () =>
    run(async () => {
      await commands.downloadMailAttachment(props.messageId, props.index);
      showToast(t("Saved to Downloads"), "success");
    }, t("Couldn't download the attachment."));
  const open = (confirmed: boolean) =>
    run(async () => {
      setConfirming(false);
      const opened = await commands.openMailAttachment(props.messageId, props.index, confirmed);
      if (!opened) setConfirming(true);
    }, t("Couldn't open the file."));

  const meta = () =>
    [props.attachment.size != null ? fileSize(props.attachment.size) : null, t(kind().label)]
      .filter(Boolean)
      .join(" · ");
  const mainLabel = () =>
    previewable() ? t("Preview {name}", { name: name() }) : t("Open {name}", { name: name() });
  return (
    <li class="flex h-11 w-65 max-w-full items-center rounded-tile border border-border bg-elev-2 pr-3">
      <button
        type="button"
        aria-label={mainLabel()}
        title={mainLabel()}
        disabled={busy()}
        onClick={() => (previewable() ? setPreviewing(true) : void open(false))}
        class="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-tile px-3 text-left hover:bg-hover"
      >
        <Dynamic component={kind().icon} size={16} class={`shrink-0 ${kind().color}`} />
        <span class="flex min-w-0 flex-col leading-tight">
          <span class="truncate text-meta font-medium">{name()}</span>
          <span class="truncate text-[0.6875rem] text-muted">{meta()}</span>
        </span>
      </button>
      <button
        type="button"
        aria-label={t("Download {name}", { name: name() })}
        title={t("Download")}
        disabled={busy()}
        onClick={() => void download()}
        class={`${iconButton} size-7 shrink-0`}
      >
        <Download size={14} />
      </button>
      <ConfirmDialog
        open={confirming()}
        title={t("Open {name}?", { name: name() })}
        message={t(
          "This type of file can run code on your computer. Open it only if you expected it from this sender.",
        )}
        confirmLabel={t("Open anyway")}
        danger
        onConfirm={() => void open(true)}
        onCancel={() => setConfirming(false)}
      />
      <Show when={previewing()}>
        <ImagePreview
          name={name()}
          load={() => commands.previewMailAttachment(props.messageId, props.index)}
          onClose={() => setPreviewing(false)}
          actions={
            <>
              <button type="button" class={smallButton} onClick={() => void download()}>
                <Download size={13} aria-hidden="true" />
                {t("Download")}
              </button>
              <button type="button" class={smallButton} onClick={() => void open(false)}>
                <ExternalLink size={13} aria-hidden="true" />
                {t("Open")}
              </button>
            </>
          }
        />
      </Show>
    </li>
  );
}

function ImagePreview(props: {
  name: string;
  load: () => Promise<string | null>;
  onClose: () => void;
  actions: JSX.Element;
}): JSX.Element {
  const [image] = createResource(() => props.load());
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && props.onClose()}
      title={props.name}
      class="flex max-h-[80vh] max-w-4xl flex-col p-4"
      actions={props.actions}
    >
      <div class="flex min-h-40 flex-1 items-center justify-center">
        <Switch
          fallback={<p class="text-muted">{t("Too large to show here: open or save it.")}</p>}
        >
          <Match when={image.error}>
            <p role="alert" class="text-muted">
              {errorMessage(image.error, t("Couldn't download the attachment."))}
            </p>
          </Match>
          <Match when={image.loading}>
            <span role="status" class="text-muted">
              {t("Loading {label}", { label: props.name })}
            </span>
          </Match>
          <Match when={image()}>
            {(url) => <img src={url()} alt={props.name} class="max-h-[70vh] object-contain" />}
          </Match>
        </Switch>
      </div>
    </Dialog>
  );
}
