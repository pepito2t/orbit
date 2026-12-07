import { For, type JSX } from "solid-js";
import type { CommitView } from "../bindings";
import { TAG_COLORS } from "../theme/tag-colors";

const LANE = 14;
const HEIGHT = 32;

const color = (lane: number) => TAG_COLORS[lane % TAG_COLORS.length] as string;
const x = (lane: number) => LANE / 2 + lane * LANE;

/** The branch graph for one row: lanes from above, the commit's dot, lanes going below. */
export function GraphCell(props: { commit: CommitView; width: number }): JSX.Element {
  const mid = HEIGHT / 2;
  return (
    <svg width={props.width * LANE} height={HEIGHT} aria-hidden="true" class="shrink-0">
      <For each={props.commit.above}>
        {([from, to]) => (
          <line x1={x(from)} y1={0} x2={x(to)} y2={mid} stroke={color(from)} stroke-width="2" />
        )}
      </For>
      <For each={props.commit.below}>
        {([from, to]) => (
          <line x1={x(from)} y1={mid} x2={x(to)} y2={HEIGHT} stroke={color(to)} stroke-width="2" />
        )}
      </For>
      <circle cx={x(props.commit.column)} cy={mid} r={4} fill={color(props.commit.column)} />
    </svg>
  );
}
