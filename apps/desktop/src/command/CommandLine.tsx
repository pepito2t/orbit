import { createEffect, createSignal, type JSX, on, Show } from "solid-js";
import { exOpen, focusPaneElement, setExOpen, showToast } from "../app/state";
import { t } from "../i18n";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { completeEx, runEx } from "./ex";

const HISTORY_KEY = "orbit.exHistory";
const HISTORY_SIZE = 50;

function loadHistory(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === "string") : [];
  } catch (error) {
    console.warn("Ignoring unreadable command history", error);
    return [];
  }
}

/** vim's `:` command line, at the bottom of the window. */
export function CommandLine(): JSX.Element {
  let input: HTMLInputElement | undefined;
  let opener: HTMLElement | null = null;
  const [text, setText] = createSignal("");
  let history = loadHistory();
  let historyAt = history.length;

  createEffect(
    on(exOpen, (open) => {
      if (!open) return;
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setText("");
      history = loadHistory();
      historyAt = history.length;
      queueMicrotask(() => input?.focus());
    }),
  );

  const close = () => {
    setExOpen(false);
    queueMicrotask(() => {
      if (opener?.isConnected && opener !== document.body) opener.focus();
      else focusPaneElement();
    });
  };

  const execute = async () => {
    const command = text().trim();
    close();
    if (!command) return;
    history = [...history.filter((entry) => entry !== command), command].slice(-HISTORY_SIZE);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    const result = await runEx(command);
    if (result.message) showToast(result.message, result.error ? "error" : "info");
  };

  const onKeyDown = async (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      await execute();
    } else if (event.key === "Escape" || (event.key === "Backspace" && text() === "")) {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") {
      event.preventDefault();
      const completed = await completeEx(text());
      if (completed) setText(completed);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      historyAt = Math.max(
        0,
        Math.min(history.length, historyAt + (event.key === "ArrowUp" ? -1 : 1)),
      );
      setText(history[historyAt] ?? "");
    }
  };

  return (
    <Show when={exOpen()}>
      <div class="fixed inset-x-0 bottom-0 z-50 flex h-8 items-center gap-1 border-t border-border bg-elev-1 px-3 font-mono text-sm">
        <span class="text-accent">:</span>
        <input
          ref={input}
          {...NO_TEXT_ASSIST}
          aria-label={t("Command line")}
          value={text()}
          onInput={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => void onKeyDown(event)}
          onBlur={() => exOpen() && setExOpen(false)}
          class="flex-1 bg-transparent text-text outline-none"
        />
        <span class="text-xs text-muted">{t("Tab complete · ↑↓ history · Esc close")}</span>
      </div>
    </Show>
  );
}
