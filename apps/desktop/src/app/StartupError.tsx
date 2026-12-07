import type { JSX } from "solid-js";
import orbitMarkDark from "../assets/orbit-mark-dark.svg";
import orbitMarkLight from "../assets/orbit-mark-light.svg";
import { theme } from "../theme/theme";

export function StartupError(props: { message: string }): JSX.Element {
  return (
    <main
      role="alert"
      class="flex h-full flex-col items-center justify-center gap-4 bg-bg p-10 text-center"
    >
      <img src={theme() === "dark" ? orbitMarkDark : orbitMarkLight} alt="" class="h-8 w-auto" />
      <h1 class="text-lg font-semibold">Orbit n'a pas pu ouvrir ton workspace</h1>
      <pre class="max-w-2xl overflow-x-auto rounded-md border border-border bg-elev-1 p-3 text-left font-mono text-xs whitespace-pre-wrap text-muted">
        {props.message}
      </pre>
      <p class="max-w-lg text-muted">
        Vérifie les droits du dossier et l'espace disque, puis relance l'app. Le détail est aussi
        dans les logs.
      </p>
    </main>
  );
}
