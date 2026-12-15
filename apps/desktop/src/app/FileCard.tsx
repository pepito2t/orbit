import Download from "lucide-solid/icons/download";
import { createSignal, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { t } from "../i18n";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { iconButton } from "../ui/inputs";
import { DRIVE_KINDS, type DriveKind } from "./drive";
import { fileSize } from "./drop";
import { showError } from "./state";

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

/** What a received file is, from its name. */
export function attachmentKind(name: string): DriveKind {
  const extension = name.includes(".") ? name.split(".").pop()?.toLowerCase() : undefined;
  return (extension && EXTENSION_KINDS[extension]) || "other";
}

/** Opens and downloads a file someone sent, one action at a time. */
export function createFileActions(file: {
  name: () => string;
  download: () => Promise<void>;
  downloadFailed: string;
  /** Answers false, and opens nothing, when the type could run code and it isn't `confirmed`. */
  open: (confirmed: boolean) => Promise<boolean>;
}) {
  const [busy, setBusy] = createSignal(false);
  const [confirming, setConfirming] = createSignal(false);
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
  const open = (confirmed: boolean) =>
    run(async () => {
      setConfirming(false);
      if (!(await file.open(confirmed))) setConfirming(true);
    }, t("Couldn't open the file."));
  return {
    busy,
    download: () => void run(file.download, file.downloadFailed),
    open: () => void open(false),
    confirmDialog: () => (
      <ConfirmDialog
        open={confirming()}
        title={t("Open {name}?", { name: file.name() })}
        message={t(
          "This type of file can run code on your computer. Open it only if you expected it from this sender.",
        )}
        confirmLabel={t("Open anyway")}
        danger
        onConfirm={() => void open(true)}
        onCancel={() => setConfirming(false)}
      />
    ),
  };
}

/** A received file: its name, size and type, a click on it, and its Download button. */
export function FileCard(props: {
  name: string;
  size: number | null | undefined;
  /** What a click on the card does. */
  label: string;
  busy: boolean;
  onClick: () => void;
  onDownload: () => void;
}): JSX.Element {
  const kind = () => DRIVE_KINDS[attachmentKind(props.name)];
  const meta = () =>
    [props.size != null ? fileSize(props.size) : null, t(kind().label)].filter(Boolean).join(" · ");
  return (
    <div class="flex h-11 w-65 max-w-full items-center rounded-tile border border-border bg-elev-2 pr-3 text-text">
      <button
        type="button"
        aria-label={props.label}
        title={props.label}
        disabled={props.busy}
        onClick={() => props.onClick()}
        class="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-tile px-3 text-left hover:bg-hover"
      >
        <Dynamic component={kind().icon} size={16} class={`shrink-0 ${kind().color}`} />
        <span class="flex min-w-0 flex-col leading-tight">
          <span class="truncate text-meta font-medium">{props.name}</span>
          <span class="truncate text-[0.6875rem] text-muted">{meta()}</span>
        </span>
      </button>
      <button
        type="button"
        aria-label={t("Download {name}", { name: props.name })}
        title={t("Download")}
        disabled={props.busy}
        onClick={() => props.onDownload()}
        class={`${iconButton} size-7 shrink-0`}
      >
        <Download size={14} />
      </button>
    </div>
  );
}
