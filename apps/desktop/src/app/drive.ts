import File from "lucide-solid/icons/file";
import FileImage from "lucide-solid/icons/file-image";
import FileSpreadsheet from "lucide-solid/icons/file-spreadsheet";
import FileText from "lucide-solid/icons/file-text";
import FileType from "lucide-solid/icons/file-type";
import Folder from "lucide-solid/icons/folder";
import Presentation from "lucide-solid/icons/presentation";
import { createEffect, createSignal, type JSX, on, onCleanup } from "solid-js";
import type { DriveFileView } from "../bindings";
import { intlLocale } from "../i18n";

export type DriveKind = "doc" | "sheet" | "slides" | "pdf" | "image" | "folder" | "other";

const GOOGLE = "application/vnd.google-apps.";

export function driveKind(mimeType: string): DriveKind {
  if (mimeType === `${GOOGLE}folder`) return "folder";
  if (mimeType === `${GOOGLE}spreadsheet` || mimeType === "text/csv") return "sheet";
  if (mimeType === `${GOOGLE}document` || mimeType.startsWith("text/")) return "doc";
  if (mimeType === `${GOOGLE}presentation`) return "slides";
  if (mimeType === "application/pdf") return "pdf";
  if (mimeType.startsWith("image/")) return "image";
  return "other";
}

type Icon = (props: { size?: number; class?: string }) => JSX.Element;

export const DRIVE_KINDS: Record<DriveKind, { icon: Icon; color: string; label: string }> = {
  doc: { icon: FileText, color: "text-kind-doc", label: "Document" },
  sheet: { icon: FileSpreadsheet, color: "text-kind-file", label: "Spreadsheet" },
  slides: { icon: Presentation, color: "text-kind-file", label: "Presentation" },
  pdf: { icon: FileType, color: "text-danger", label: "PDF" },
  image: { icon: FileImage, color: "text-kind-person", label: "Image" },
  folder: { icon: Folder, color: "text-kind-forge", label: "Folder" },
  other: { icon: File, color: "text-kind-file", label: "File" },
};

/** A file is the same file only in the same account: two accounts can see one document. */
export const driveKey = (file: Pick<DriveFileView, "account_id" | "id">): string =>
  `${file.account_id}:${file.id}`;

/** How the agent composer names a Drive file in a message's context. */
export const driveReference = (file: Pick<DriveFileView, "account_id" | "id">): string =>
  `drive:${driveKey(file)}`;

/** Rows of a CSV text (RFC 4180: quoted fields hold commas, quotes and line breaks). */
export function parseCsv(text: string, maxRows = Number.POSITIVE_INFINITY): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let at = 0; at < text.length && rows.length < maxRows; at++) {
    const char = text[at];
    if (quoted) {
      if (char === '"' && text[at + 1] === '"') {
        field += '"';
        at++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  if ((field !== "" || row.length > 0) && rows.length < maxRows) rows.push([...row, field]);
  return rows;
}

/** `source`, once it has stopped changing for `ms`: Drive is asked as the user pauses, not per key. */
export function createDebounced<T>(source: () => T, ms: number): () => T {
  const [value, setValue] = createSignal(source());
  createEffect(
    on(
      source,
      (next) => {
        const timer = setTimeout(() => setValue(() => next), ms);
        onCleanup(() => clearTimeout(timer));
      },
      { defer: true },
    ),
  );
  return value;
}

/** A Drive search asked from elsewhere (⌘K): the Drive view shows it and selects the file. */
export interface DriveRequest {
  query: string;
  key: string | null;
}

export const [driveRequest, setDriveRequest] = createSignal<DriveRequest | null>(null);

export interface DriveFolder {
  accountId: string;
  id: string;
  name: string;
}

/** Drive's name for the top of "My Drive". */
export const DRIVE_ROOT = "root";

export type DriveSectionName = "recent" | "starred" | "shared";

const ACCOUNT_KEY = "orbit.drive.account";

/** Where the Drive view is, shared with its sidebar. */
export const [driveAccount, setDriveAccountState] = createSignal<string | null>(
  localStorage.getItem(ACCOUNT_KEY),
);
export const [driveSection, setDriveSection] = createSignal<DriveSectionName>("recent");
export const [driveSearch, setDriveSearch] = createSignal("");
export const [driveFolders, setDriveFolders] = createSignal<DriveFolder[]>([]);

export function setDriveAccount(id: string | null): void {
  setDriveAccountState(id);
  if (id) localStorage.setItem(ACCOUNT_KEY, id);
  else localStorage.removeItem(ACCOUNT_KEY);
}

/** Shows `folders` (a path from the top) or, with none, one account's Recent / Starred. */
export function browseDrive(
  accountId: string,
  section: DriveSectionName,
  folders: DriveFolder[],
): void {
  setDriveAccount(accountId);
  setDriveSearch("");
  setDriveSection(section);
  setDriveFolders(folders);
}

/** Whether the preview pane is open: it stays shut until a file is opened. */
export const [previewOpen, setPreviewOpen] = createSignal(false);

export type DriveLayout = "list" | "grid";

const LAYOUT_KEY = "orbit.drive.layout";

export const [driveLayout, setDriveLayoutState] = createSignal<DriveLayout>(
  localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "grid",
);

export function setDriveLayout(layout: DriveLayout): void {
  setDriveLayoutState(layout);
  localStorage.setItem(LAYOUT_KEY, layout);
}

export type DriveSort = "modified" | "name";

export const [driveSort, setDriveSort] = createSignal<DriveSort>("modified");

const isFolder = (file: DriveFileView) => driveKind(file.mime_type) === "folder";

/** Latest change first; by name, folders lead as in Drive. */
export function sortFiles(files: readonly DriveFileView[], sort: DriveSort): DriveFileView[] {
  if (sort === "modified")
    // Google's times are all UTC with the same format: text order is time order.
    return [...files].sort((a, b) => (b.modified_at ?? "").localeCompare(a.modified_at ?? ""));
  const byName = new Intl.Collator(intlLocale(), { numeric: true, sensitivity: "base" });
  return [...files].sort(
    (a, b) => Number(isFolder(b)) - Number(isFolder(a)) || byName.compare(a.name, b.name),
  );
}

const DAY_MS = 86_400_000;

/** The grid's heading for a file changed at `at`: Recent (three days), this week, or earlier. */
export function driveGroup(at: string | null | undefined, now: Date): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const time = at ? new Date(at).getTime() : 0;
  if (time >= today - 3 * DAY_MS) return "Recent";
  return time >= today - 6 * DAY_MS ? "Earlier this week" : "Earlier";
}

/** Storage as Google shows it: "4.2 GB", "15 GB" (decimal units, like Drive's own). */
export function storageSize(bytes: number): string {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return new Intl.NumberFormat(intlLocale(), {
    style: "unit",
    unit: units[unit],
    unitDisplay: "short",
    maximumFractionDigits: value < 10 && unit > 0 ? 1 : 0,
  }).format(value);
}
