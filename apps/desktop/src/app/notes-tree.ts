import type { TreeFile } from "../bindings";
import { fileTitle, type PlainKind, plainKindOf } from "./plain-files";

export interface TreePlainFile {
  /** Inside the vault, `/`-separated. */
  path: string;
  name: string;
  kind: PlainKind;
}

export interface TreeFolder {
  name: string;
  /** Inside the vault, `/`-separated; empty for the vault itself. */
  path: string;
  folders: TreeFolder[];
  files: { id: string; name: string; path: string }[];
  /** Files that are no docs (bases, spreadsheets), listed after the docs. */
  plain: TreePlainFile[];
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

function sortTree(folder: TreeFolder): TreeFolder {
  return {
    ...folder,
    folders: folder.folders.map(sortTree).sort(byName),
    files: [...folder.files].sort(byName),
    plain: [...folder.plain].sort(byName),
  };
}

function folderAt(root: TreeFolder, parts: readonly string[]): TreeFolder {
  let folder = root;
  for (const part of parts) {
    let child = folder.folders.find((candidate) => candidate.name === part);
    if (!child) {
      const path = folder.path ? `${folder.path}/${part}` : part;
      child = { name: part, path, folders: [], files: [], plain: [] };
      folder.folders.push(child);
    }
    folder = child;
  }
  return folder;
}

/**
 * A vault's file paths, folders (empty ones too) and plain files as nested folders, folders and
 * files each sorted by name.
 */
export function buildTree(
  files: readonly TreeFile[],
  folders: readonly string[],
  plainFiles: readonly string[] = [],
): TreeFolder {
  const root: TreeFolder = { name: "", path: "", folders: [], files: [], plain: [] };
  for (const path of folders) folderAt(root, path.split("/"));
  for (const file of files) {
    const parts = file.path.split("/");
    const fileName = parts.pop() ?? file.path;
    folderAt(root, parts).files.push({
      id: file.id,
      name: fileName.replace(/\.md$/i, ""),
      path: file.path,
    });
  }
  for (const path of plainFiles) {
    const kind = plainKindOf(path);
    if (!kind) continue;
    folderAt(root, path.split("/").slice(0, -1)).plain.push({ path, name: fileTitle(path), kind });
  }
  return sortTree(root);
}
