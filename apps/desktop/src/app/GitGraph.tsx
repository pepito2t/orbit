import { For, type JSX } from "solid-js";
import type { CommitView } from "../bindings";
import { TAG_COLORS } from "../theme/tag-colors";

const LANE = 14;
/** The graph's column: as wide as the mockup's, wider only when the lanes need it. */
const MIN_WIDTH = 110;

/** The main line in the accent, the first branch off it in the forge colour, then the tag hues. */
const color = (lane: number) =>
  lane === 0
    ? "var(--accent)"
    : lane === 1
      ? "var(--kind-forge)"
      : (TAG_COLORS[lane % TAG_COLORS.length] as string);
const x = (lane: number) => LANE / 2 + lane * LANE;

/** The branch graph for one row, as tall as the row: lanes from above, the commit's dot, lanes
 * going below. */
export function GraphCell(props: { commit: CommitView; width: number }): JSX.Element {
  const mid = "50%";
  const HEIGHT = "100%";
  return (
    <svg width={Math.max(MIN_WIDTH, props.width * LANE)} aria-hidden="true" class="h-full shrink-0">
      <For each={props.commit.above}>
        {([from, to]) => (
          <line x1={x(from)} y1={0} x2={x(to)} y2={mid} stroke={color(from)} stroke-width="1" />
        )}
      </For>
      <For each={props.commit.below}>
        {([from, to]) => (
          <line x1={x(from)} y1={mid} x2={x(to)} y2={HEIGHT} stroke={color(to)} stroke-width="1" />
        )}
      </For>
      <circle cx={x(props.commit.column)} cy={mid} r={4} fill={color(props.commit.column)} />
    </svg>
  );
}
