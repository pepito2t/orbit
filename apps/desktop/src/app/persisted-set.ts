import { type Accessor, createSignal } from "solid-js";

function readIds(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch (failure) {
    console.warn(`cannot read ${key}`, failure);
    return [];
  }
}

/** Ids kept on this device under `key` (collapsed accounts, say), and a toggle for one. */
export function persistedSet(key: string): [Accessor<ReadonlySet<string>>, (id: string) => void] {
  const [ids, setIds] = createSignal<ReadonlySet<string>>(new Set(readIds(key)));
  const toggle = (id: string) => {
    const next = new Set(ids());
    if (!next.delete(id)) next.add(id);
    setIds(next);
    try {
      localStorage.setItem(key, JSON.stringify([...next]));
    } catch (failure) {
      console.warn(`cannot save ${key}`, failure);
    }
  };
  return [ids, toggle];
}
