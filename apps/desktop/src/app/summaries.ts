import { createEffect, createRoot, on } from "solid-js";
import { createStore } from "solid-js/store";
import { type BlockSummary_Serialize, commands } from "../bindings";
import { dataVersion } from "./blocks";

export type BlockSummary = BlockSummary_Serialize;

/** `null` = the block does not exist (deleted); missing key = not loaded yet. */
const [cache, setCache] = createStore<Record<string, BlockSummary | null>>({});
const pending = new Set<string>();
let flushScheduled = false;

function flush(): void {
  flushScheduled = false;
  const ids = [...pending];
  pending.clear();
  if (ids.length === 0) return;
  commands
    .blockSummaries(ids)
    .then((summaries) => {
      const found = new Map(summaries.map((summary) => [summary.block.id, summary]));
      for (const id of ids) setCache(id, found.get(id) ?? null);
    })
    .catch((error: unknown) => console.warn("block_summaries failed", error));
}

function request(id: string): void {
  pending.add(id);
  if (!flushScheduled) {
    flushScheduled = true;
    // Every pill rendered in the same tick shares one IPC call.
    queueMicrotask(flush);
  }
}

/** Live summary of a block for pills; loads lazily and refreshes after any write. */
export function summaryOf(id: string): BlockSummary | null | undefined {
  if (!(id in cache) && !pending.has(id)) request(id);
  return cache[id];
}

createRoot(() => {
  createEffect(
    on(
      dataVersion,
      () => {
        for (const id of Object.keys(cache)) request(id);
      },
      { defer: true },
    ),
  );
});
