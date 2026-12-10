import type { TreeFile } from "../bindings";

export interface TreeFolder {
  name: string;
  /** Inside the vault, `/`-separated; empty for the vault itself. */
  path: string;
  folders: TreeFolder[];
  files: { id: string; name: string }[];
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

function sortTree(folder: TreeFolder): TreeFolder {
  return {
    ...folder,
    folders: folder.folders.map(sortTree).sort(byName),
    files: [...folder.files].sort(byName),
  };
}

/** A vault's file paths as nested folders, folders and files each sorted by name. */
export function buildTree(files: readonly TreeFile[]): TreeFolder {
  const root: TreeFolder = { name: "", path: "", folders: [], files: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    const fileName = parts.pop() ?? file.path;
    let folder = root;
    for (const part of parts) {
      let child = folder.folders.find((candidate) => candidate.name === part);
      if (!child) {
        const path = folder.path ? `${folder.path}/${part}` : part;
        child = { name: part, path, folders: [], files: [] };
        folder.folders.push(child);
      }
      folder = child;
    }
    folder.files.push({ id: file.id, name: fileName.replace(/\.md$/i, "") });
  }
  return sortTree(root);
}
