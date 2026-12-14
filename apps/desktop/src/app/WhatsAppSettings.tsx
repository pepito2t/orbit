import { createResource, createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import { commands, type WhatsAppPairing, type WhatsAppQr } from "../bindings";
import { t } from "../i18n";
import { field, NO_TEXT_ASSIST, smallButton } from "../ui/inputs";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { bumpWhatsApp, whatsappVersion } from "./whatsapp";

/** Scanners need a light margin of four modules around the code. */
const QUIET_ZONE = 4;

function QrCode(props: { qr: WhatsAppQr }): JSX.Element {
  const path = () =>
    props.qr.dark
      .map((dark, index) =>
        dark
          ? `M${(index % props.qr.size) + QUIET_ZONE} ${Math.floor(index / props.qr.size) + QUIET_ZONE}h1v1h-1z`
          : "",
      )
      .join("");
  const side = () => props.qr.size + 2 * QUIET_ZONE;
  return (
    <svg
      role="img"
      aria-label={t("QR code to scan with WhatsApp on your phone")}
      viewBox={`0 0 ${side()} ${side()}`}
      shape-rendering="crispEdges"
      class="size-56 rounded-key bg-qr-light"
    >
      <path d={path()} class="fill-qr-dark" />
    </svg>
  );
}

function PhoneCode(): JSX.Element {
  const [phone, setPhone] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!phone().trim()) return;
    setError(null);
    setBusy(true);
    try {
      await commands.whatsappPairPhone(phone());
      bumpWhatsApp();
    } catch (cause) {
      setError(errorMessage(cause, t("Couldn't get a code.")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="flex flex-col gap-2" onSubmit={(event) => void submit(event)}>
      <label for="whatsapp-phone" class="text-row">
        {t("Or link with your phone number")}
      </label>
      <div class="flex items-center gap-2">
        <input
          id="whatsapp-phone"
          {...NO_TEXT_ASSIST}
          type="tel"
          placeholder="+33 6 12 34 56 78"
          value={phone()}
          onInput={(event) => setPhone(event.currentTarget.value)}
          class={`${field} w-56`}
        />
        <button type="submit" class={smallButton} disabled={busy() || !phone().trim()}>
          {t("Get a code")}
        </button>
      </div>
      <Show when={error()}>
        <p role="alert" class="text-meta text-danger">
          {error()}
        </p>
      </Show>
    </form>
  );
}

function PairingSteps(props: { pairing: WhatsAppPairing; onRetry: () => void }): JSX.Element {
  return (
    <div class="flex flex-col gap-4">
      <ol class="flex list-decimal flex-col gap-1 pl-5 text-row">
        <For
          each={[
            t("Open WhatsApp on your phone."),
            t("Go to Settings › Linked devices › Link a device."),
            t("Scan this code, or choose to link with a phone number and type the code below."),
          ]}
        >
          {(step) => <li>{step}</li>}
        </For>
      </ol>
      <Switch>
        <Match when={props.pairing.expired}>
          <div class="flex items-center gap-3">
            <p class="text-muted">{t("The code expired.")}</p>
            <button type="button" class={smallButton} onClick={() => props.onRetry()}>
              {t("Show a new code")}
            </button>
          </div>
        </Match>
        <Match when={props.pairing.qr}>{(qr) => <QrCode qr={qr()} />}</Match>
        <Match when={true}>
          <p class="text-muted">{t("Waiting for a code from WhatsApp…")}</p>
        </Match>
      </Switch>
      <Show when={props.pairing.code} fallback={<PhoneCode />}>
        {(code) => (
          <p class="text-row">
            {t("Type this code on your phone:")}{" "}
            <span class="font-mono text-lg font-medium tracking-widest">{code()}</span>
          </p>
        )}
      </Show>
    </div>
  );
}

/** Settings › Apps › WhatsApp: link Orbit as a device of the phone, by QR code or by code. */
export function WhatsAppSettings(): JSX.Element {
  const [status] = createResource(whatsappVersion, () => commands.whatsappStatus());
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const run = async (work: () => Promise<void>, failure: string) => {
    setError(null);
    setBusy(true);
    try {
      await work();
      bumpWhatsApp();
    } catch (cause) {
      setError(errorMessage(cause, failure));
    } finally {
      setBusy(false);
    }
  };
  const link = () =>
    void run(async () => {
      await commands.whatsappSignIn();
    }, t("Couldn't reach WhatsApp."));
  const signOut = () =>
    void run(async () => {
      await commands.whatsappSignOut();
    }, t("Couldn't sign out."));

  return (
    <section class="flex flex-col gap-4">
      <p class="text-muted">
        {t(
          "Your chats, read and answered from Orbit, which links to your phone like WhatsApp Web. Messages are kept on this computer only, and deleted when you sign out.",
        )}
      </p>
      <p role="note" class="rounded-key border border-danger px-3 py-2 text-meta">
        {t(
          "Orbit connects as a linked device through an unofficial client. WhatsApp's terms don't allow this and may restrict or ban an account; Orbit behaves like WhatsApp Web (no bulk sending) to keep the risk low.",
        )}
      </p>
      <Switch>
        <Match when={ready(status)?.signed_in}>
          <div class="flex items-center gap-3 rounded-tile border border-border bg-elev-2 px-3 py-2">
            <span class="flex-1">{t("Linked to WhatsApp")}</span>
            <button type="button" class={smallButton} disabled={busy()} onClick={signOut}>
              {t("Sign out")}
            </button>
          </div>
        </Match>
        <Match when={ready(status)?.pairing}>
          {(pairing) => (
            <>
              <PairingSteps pairing={pairing()} onRetry={link} />
              <button
                type="button"
                class="w-fit text-meta text-muted hover:text-text"
                disabled={busy()}
                onClick={signOut}
              >
                {t("Cancel")}
              </button>
            </>
          )}
        </Match>
        <Match when={ready(status)}>
          <button type="button" class={`${smallButton} w-fit`} disabled={busy()} onClick={link}>
            {t("Link WhatsApp")}
          </button>
        </Match>
      </Switch>
      <Show when={error()}>
        <p role="alert" class="text-meta text-danger">
          {error()}
        </p>
      </Show>
    </section>
  );
}
