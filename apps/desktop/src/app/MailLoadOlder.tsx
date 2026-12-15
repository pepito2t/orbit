import { createSignal, type JSX, onCleanup, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { smallButton } from "../ui/inputs";
import { notifyDataChanged } from "./blocks";
import { type MailPlace, placeKey } from "./mail";
import { showError } from "./state";

/** Conversations shown per step of a mail list. */
export const THREAD_PAGE = 500;

/** Places whose server has nothing older, for this session. */
const exhausted = new Set<string>();

/**
 * Under a mail list's last row: reaching it shows more. Stored conversations come first, a page
 * at a time; once all are shown, older mail is downloaded from the server.
 */
export function MailLoadOlder(props: {
  place: MailPlace;
  /** Conversations the list got. */
  shown: number;
  /** Conversations it asked for: fewer came when nothing more is stored. */
  limit: number;
  onShowMore: () => void;
}): JSX.Element {
  const [loading, setLoading] = createSignal(false);
  const [done, setDone] = createSignal(new Set(exhausted));
  const storedMore = () => props.shown >= props.limit;
  const finished = () => !storedMore() && done().has(placeKey(props.place));
  const more = async () => {
    if (loading() || finished()) return;
    if (storedMore()) {
      props.onShowMore();
      return;
    }
    const place = props.place;
    setLoading(true);
    try {
      const added = await commands.loadOlderMail(
        place.mailbox,
        place.account,
        place.folder ?? null,
      );
      if (added > 0) notifyDataChanged();
      else {
        exhausted.add(placeKey(place));
        setDone(new Set(exhausted));
      }
    } catch (failure) {
      showError(failure, t("Couldn't load older mail."));
    } finally {
      setLoading(false);
    }
  };
  const watch = (element: HTMLElement) => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((seen) => {
      if (seen.some((entry) => entry.isIntersecting)) void more();
    });
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  };
  return (
    <Show when={props.shown > 0 && !finished()}>
      <div ref={watch} class="flex justify-center py-3">
        <button type="button" class={smallButton} disabled={loading()} onClick={() => void more()}>
          {loading() ? t("Loading older mail…") : t("Load older mail")}
        </button>
      </div>
    </Show>
  );
}
