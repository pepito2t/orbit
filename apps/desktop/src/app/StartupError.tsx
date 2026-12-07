import type { JSX } from "solid-js";
import { t } from "../i18n";
import { OrbitMark } from "../ui/OrbitMark";

export function StartupError(props: { message: string }): JSX.Element {
  return (
    <main
      role="alert"
      class="flex h-full flex-col items-center justify-center gap-4 bg-bg p-10 text-center"
    >
      <OrbitMark size={32} tone="mono" class="text-muted" />
      <h1 class="text-lg font-semibold">{t("Orbit couldn't open your workspace")}</h1>
      <pre class="max-w-2xl overflow-x-auto rounded-md border border-border bg-elev-1 p-3 text-left font-mono text-xs whitespace-pre-wrap text-muted">
        {props.message}
      </pre>
      <p class="max-w-lg text-muted">
        {t(
          "Check the folder permissions and disk space, then restart the app. The details are also in the logs.",
        )}
      </p>
    </main>
  );
}
