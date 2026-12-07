import { For, type JSX, Match, Show, Switch } from "solid-js";
import type { SplitNode } from "./layout";
import { PaneView } from "./PaneView";
import { layout } from "./state";

/** Draws the split tree: nested rows and columns of panes, separated by 1 px lines. */
export function SplitTree(props: { node: SplitNode }): JSX.Element {
  return (
    <Switch>
      <Match when={props.node.type === "pane" && props.node}>
        {(node) => {
          // Read once: a pane torn down when it becomes a split may still ask for its index
          // while cleaning up, when the Match accessor is already stale.
          const id = node().id;
          const index = () => layout.panes.findIndex((pane) => pane.id === id);
          const pane = () => layout.panes[index()];
          return (
            <Show when={pane()}>{(found) => <PaneView pane={found()} index={index()} />}</Show>
          );
        }}
      </Match>
      <Match when={props.node.type === "split"}>
        {(_) => {
          const split = () => props.node as Extract<SplitNode, { type: "split" }>;
          return (
            <div
              class="flex min-h-0 min-w-0 flex-1"
              classList={{
                "flex-row divide-x divide-border": split().direction === "row",
                "flex-col divide-y divide-border": split().direction === "column",
              }}
            >
              <For each={split().children}>{(child) => <SplitTree node={child} />}</For>
            </div>
          );
        }}
      </Match>
    </Switch>
  );
}
