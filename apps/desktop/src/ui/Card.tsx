import type { JSX } from "solid-js";
import { card } from "./inputs";

/** A surface on the page: paper fill, 1 px edge, 12 px corners, no shadow at rest. */
export function Card(props: {
  children: JSX.Element;
  class?: string;
  "aria-label"?: string;
}): JSX.Element {
  return (
    <section aria-label={props["aria-label"]} class={`${card} p-3.5 ${props.class ?? ""}`}>
      {props.children}
    </section>
  );
}
