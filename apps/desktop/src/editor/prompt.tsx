import { computePosition, flip, offset, type ReferenceElement, shift } from "@floating-ui/dom";
import { render } from "solid-js/web";
import { t } from "../i18n";
import { field, NO_TEXT_ASSIST, primaryButton } from "../ui/inputs";

export interface PromptOptions {
  anchor: ReferenceElement;
  label: string;
  value: string;
  placeholder?: string;
  /** A textarea, submitted with ⌘↩ (↩ adds a line). */
  multiline?: boolean;
  onSubmit: (value: string) => void;
}

let closeOpen: (() => void) | null = null;

/** A small field floating under `anchor` (a link's URL, a formula); Esc or a click away cancels. */
export function openPrompt(options: PromptOptions): void {
  closeOpen?.();
  const container = document.createElement("div");
  container.className = "fixed top-0 left-0 z-50";
  document.body.append(container);
  let input: HTMLInputElement | HTMLTextAreaElement | undefined;

  const close = () => {
    dispose();
    container.remove();
    document.removeEventListener("mousedown", onOutside, true);
    if (closeOpen === close) closeOpen = null;
  };
  const submit = () => {
    const value = input?.value ?? "";
    close();
    options.onSubmit(value);
  };
  const onOutside = (event: MouseEvent) => {
    if (!container.contains(event.target as Node)) close();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Enter" && (!options.multiline || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };

  const dispose = render(
    () => (
      <form
        aria-label={options.label}
        class="flex w-80 flex-col gap-2 rounded-tile border border-border bg-elev-2 p-2 shadow-menu animate-pop-in"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {options.multiline ? (
          <textarea
            ref={(element) => {
              input = element;
            }}
            {...NO_TEXT_ASSIST}
            aria-label={options.label}
            placeholder={options.placeholder}
            value={options.value}
            rows={4}
            onKeyDown={onKeyDown}
            class={`${field.replace("h-8", "min-h-20")} py-1.5 font-mono text-xs`}
          />
        ) : (
          <input
            ref={(element) => {
              input = element;
            }}
            {...NO_TEXT_ASSIST}
            aria-label={options.label}
            placeholder={options.placeholder}
            value={options.value}
            onKeyDown={onKeyDown}
            class={field}
          />
        )}
        <div class="flex justify-end">
          <button type="submit" class={primaryButton}>
            {t("Apply")}
          </button>
        </div>
      </form>
    ),
    container,
  );

  closeOpen = close;
  document.addEventListener("mousedown", onOutside, true);
  computePosition(options.anchor, container, {
    placement: "bottom-start",
    middleware: [offset(6), flip(), shift({ padding: 8 })],
  })
    .then(({ x, y }) => {
      container.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    })
    .catch((error: unknown) => console.warn("prompt placement failed", error));
  queueMicrotask(() => {
    input?.focus();
    input?.select();
  });
}
