import { createEffect, createSignal, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { commands, type WebApp } from "../bindings";
import { t } from "../i18n";
import { isOverlayOpen } from "../keymap/keymap";
import { BrandIcon } from "../ui/BrandIcon";
import { showError, toast } from "./state";
import { presetOf, webAppById } from "./web-apps";

export function WebAppIcon(props: { app: WebApp; size: number }): JSX.Element {
  const preset = () => presetOf(props.app);
  return (
    <Show
      when={props.app.icon}
      fallback={
        <BrandIcon
          icon={preset()?.icon}
          name={props.app.name}
          color={preset()?.color ?? "var(--accent)"}
          size={props.size}
        />
      }
    >
      {(icon) => (
        <img
          src={icon()}
          alt=""
          aria-hidden="true"
          class="shrink-0 rounded-md object-contain"
          style={{ width: `${props.size}px`, height: `${props.size}px` }}
        />
      )}
    </Show>
  );
}

/**
 * Holds the place of a web app's native webview, which Rust lays over this element. The webview
 * hides while a dialog or an error toast is up: native views draw above the page, they would
 * cover it. Other toasts are passing confirmations; notifications go to system banners instead.
 */
export function WebAppView(props: { id: string; focused: boolean }): JSX.Element {
  let host: HTMLDivElement | undefined;
  const app = () => webAppById(props.id);
  const [overlay, setOverlay] = createSignal(isOverlayOpen());
  const [size, setSize] = createSignal(0);
  const visible = () => app() !== undefined && !overlay() && toast()?.tone !== "error";

  const place = (focus: boolean) => {
    const box = host?.getBoundingClientRect();
    if (!box) return;
    const bounds = { x: box.left, y: box.top, width: box.width, height: box.height };
    commands
      .showWebApp(props.id, bounds, focus)
      .catch((error: unknown) => showError(error, t("Couldn't open this web app.")));
  };
  const hide = () => {
    commands
      .hideWebApp(props.id)
      .catch((error: unknown) => console.warn("cannot hide the web app", error));
  };

  onMount(() => {
    const dialogs = new MutationObserver(() => setOverlay(isOverlayOpen()));
    dialogs.observe(document.body, { childList: true, subtree: true });
    const resizes = new ResizeObserver(() => setSize((count) => count + 1));
    if (host) resizes.observe(host);
    onCleanup(() => {
      dialogs.disconnect();
      resizes.disconnect();
      hide();
    });
  });

  createEffect(
    on([visible, () => props.focused], ([shown, focused]) => (shown ? place(focused) : hide())),
  );
  createEffect(on(size, () => visible() && place(false), { defer: true }));

  return (
    <div ref={host} class="flex min-h-0 flex-1 items-center justify-center text-xs text-muted">
      <Show when={app()} fallback={t("This web app was removed.")}>
        {(current) => t("Opening {name}…", { name: current().name })}
      </Show>
    </div>
  );
}
