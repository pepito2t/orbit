import ImageOff from "lucide-solid/icons/image-off";
import { createMemo, createSignal, type JSX, onCleanup, Show } from "solid-js";
import { t } from "../i18n";
import { smallButton } from "../ui/inputs";
import { QuoteToggle } from "./MailQuoteToggle";
import { openMailLink } from "./mail";
import { clickedLink, fitZoom, mailFrame, QUOTE_SHOWN } from "./mail-html";

/** An HTML mail on a light sheet, in a frame that runs no script and loads web images only on request. */
export function MailHtml(props: {
  html: string;
  subject: string;
  /** On paper: the quoted history shows, without its button. */
  printing?: boolean;
}): JSX.Element {
  const [allowImages, setAllowImages] = createSignal(false);
  const frame = createMemo(() => mailFrame(props.html, allowImages(), props.subject));
  const [quoteShown, setQuoteShown] = createSignal(props.printing === true);
  let applyQuote = (_shrink: boolean) => {};
  let observers: ResizeObserver[] = [];
  const disconnect = () => {
    for (const observer of observers) observer.disconnect();
  };
  onCleanup(disconnect);

  const watchFrame = (element: HTMLIFrameElement) => {
    const doc = element.contentDocument;
    if (!doc) return;
    const root = doc.documentElement;
    const fitHeight = () => {
      element.style.height = `${doc.documentElement.scrollHeight}px`;
    };
    // Fixed-width newsletters wider than the reader are scaled down, like other mail apps do.
    let fittedWidth = -1;
    const fitWidth = () => {
      const width = element.clientWidth;
      if (width === fittedWidth) return;
      fittedWidth = width;
      doc.body.style.removeProperty("zoom");
      doc.body.style.setProperty("zoom", String(fitZoom(doc.documentElement.scrollWidth, width)));
      fitHeight();
    };
    applyQuote = (shrink) => {
      root.toggleAttribute(QUOTE_SHOWN, quoteShown());
      // A page is never measured smaller than its frame: start over to let it shrink.
      if (shrink) element.style.height = "0";
      fittedWidth = -1;
      fitWidth();
    };
    applyQuote(false);
    disconnect();
    observers = [new ResizeObserver(fitHeight), new ResizeObserver(fitWidth)];
    observers[0]?.observe(doc.body);
    observers[1]?.observe(element);
    doc.addEventListener("click", (event) => {
      event.preventDefault();
      const href = clickedLink(event.target);
      if (href) openMailLink(href);
    });
  };

  return (
    <div class="flex flex-col gap-2">
      <Show when={frame().remoteImages && !allowImages()}>
        <div class="flex items-center gap-2 text-meta text-muted">
          <ImageOff size={14} class="shrink-0" />
          <span>{t("Images from the web are hidden to protect your privacy.")}</span>
          <button
            type="button"
            class={`${smallButton} shrink-0 whitespace-nowrap`}
            onClick={() => setAllowImages(true)}
          >
            {t("Load images")}
          </button>
        </div>
      </Show>
      <div data-theme="light" class="overflow-hidden rounded-tile border border-border bg-bg">
        {/* allow-same-origin without allow-scripts: nothing in the mail runs, while Orbit can size the frame and catch link clicks. */}
        <iframe
          title={props.subject}
          sandbox="allow-same-origin"
          srcdoc={frame().srcdoc}
          class="block h-0 w-full"
          onLoad={(event) => watchFrame(event.currentTarget)}
        />
      </div>
      {/* Outside the frame: on macOS, WebKit runs no listener in a frame without scripts (ADR 0074). */}
      <Show when={frame().quoted && !props.printing}>
        <QuoteToggle
          shown={quoteShown()}
          onToggle={(shown) => {
            setQuoteShown(shown);
            applyQuote(!shown);
          }}
        />
      </Show>
    </div>
  );
}
