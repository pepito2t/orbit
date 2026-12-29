import File from "lucide-solid/icons/file";
import FileImage from "lucide-solid/icons/file-image";
import FileSpreadsheet from "lucide-solid/icons/file-spreadsheet";
import FileText from "lucide-solid/icons/file-text";
import FileType from "lucide-solid/icons/file-type";
import Presentation from "lucide-solid/icons/presentation";
import type { JSX } from "solid-js";

export type FileKind = "doc" | "sheet" | "slides" | "pdf" | "image" | "other";

type Icon = (props: { size?: number; class?: string }) => JSX.Element;

export const FILE_KINDS: Record<FileKind, { icon: Icon; color: string; label: string }> = {
  doc: { icon: FileText, color: "text-kind-doc", label: "Document" },
  sheet: { icon: FileSpreadsheet, color: "text-kind-file", label: "Spreadsheet" },
  slides: { icon: Presentation, color: "text-kind-file", label: "Presentation" },
  pdf: { icon: FileType, color: "text-danger", label: "PDF" },
  image: { icon: FileImage, color: "text-kind-person", label: "Image" },
  other: { icon: File, color: "text-kind-file", label: "File" },
};
