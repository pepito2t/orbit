import Download from "lucide-solid/icons/download";
import ExternalLink from "lucide-solid/icons/external-link";
import { createResource, createSignal, type JSX, Match, Show, Switch } from "solid-js";
import { type AttachmentView, commands } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { smallButton } from "../ui/inputs";
import { errorMessage } from "./errors";
import { createFileActions, FileCard } from "./FileCard";
import { showToast } from "./state";

/** Images every webview draws; the rest opens in the system's app. */
const PREVIEWED = /\.(?:png|jpe?g|gif|webp)$/i;

/** A file of a message: opened, previewed when it is an image, or saved to Downloads. */
export function MailAttachment(props: {
  attachment: AttachmentView;
  messageId: string;
  index: number;
}): JSX.Element {
  const name = () => props.attachment.name;
  const previewable = () => PREVIEWED.test(name());
  const [previewing, setPreviewing] = createSignal(false);
  const actions = createFileActions({
    name,
    download: async () => {
      await commands.downloadMailAttachment(props.messageId, props.index);
      showToast(t("Saved to Downloads"), "success");
    },
    downloadFailed: t("Couldn't download the attachment."),
    open: (confirmed) => commands.openMailAttachment(props.messageId, props.index, confirmed),
  });
  return (
    <li class="max-w-full">
      <FileCard
        name={name()}
        size={props.attachment.size}
        label={
          previewable() ? t("Preview {name}", { name: name() }) : t("Open {name}", { name: name() })
        }
        busy={actions.busy()}
        onClick={() => (previewable() ? setPreviewing(true) : actions.open())}
        onDownload={actions.download}
      />
      {actions.confirmDialog()}
      <Show when={previewing()}>
        <ImagePreview
          name={name()}
          load={() => commands.previewMailAttachment(props.messageId, props.index)}
          onClose={() => setPreviewing(false)}
          actions={
            <>
              <button type="button" class={smallButton} onClick={actions.download}>
                <Download size={13} aria-hidden="true" />
                {t("Download")}
              </button>
              <button type="button" class={smallButton} onClick={actions.open}>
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
