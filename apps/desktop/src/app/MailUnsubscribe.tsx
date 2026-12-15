import { createSignal, type JSX, Show } from "solid-js";
import { commands, type MailView } from "../bindings";
import { t } from "../i18n";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { smallButton } from "../ui/inputs";
import { openMailLink, personName } from "./mail";
import { showError, showToast } from "./state";

/** Where unsubscribing goes: a one-click request sent by Orbit, the browser, or the composer. */
export function unsubscribeWay(message: MailView): "one-click" | "web" | "mail" | null {
  const unsubscribe = message.unsubscribe;
  if (!unsubscribe) return null;
  if (unsubscribe.one_click) return "one-click";
  return unsubscribe.link.toLowerCase().startsWith("mailto:") ? "mail" : "web";
}

/** "Unsubscribe" in a message's header, when the sender offers it; asks first. */
export function MailUnsubscribe(props: { message: MailView }): JSX.Element {
  const [asking, setAsking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const way = () => unsubscribeWay(props.message);
  const explanation = () =>
    ({
      "one-click": t("Orbit asks the sender to take you off this list."),
      web: t("The sender's unsubscribe page opens in your browser."),
      mail: t("A message to the sender's list is prepared for you to send."),
    })[way() ?? "web"];
  const unsubscribe = async () => {
    setAsking(false);
    const link = props.message.unsubscribe?.link;
    if (!link) return;
    if (way() !== "one-click") {
      openMailLink(link);
      return;
    }
    setBusy(true);
    try {
      await commands.unsubscribeMail(props.message.id);
      showToast(t("Unsubscribed"), "success");
    } catch (failure) {
      showError(failure, t("Couldn't unsubscribe."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Show when={!props.message.outgoing && way()}>
      <button
        type="button"
        class={`${smallButton} h-6 shrink-0`}
        disabled={busy()}
        onClick={() => setAsking(true)}
      >
        {t("Unsubscribe")}
      </button>
      <ConfirmDialog
        open={asking()}
        title={t("Unsubscribe from {sender}?", { sender: personName(props.message.from) })}
        message={explanation()}
        confirmLabel={t("Unsubscribe")}
        onConfirm={() => void unsubscribe()}
        onCancel={() => setAsking(false)}
      />
    </Show>
  );
}
