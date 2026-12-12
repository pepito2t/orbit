import { createResource, createSignal, type JSX, Match, Show, Switch } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { dangerButton, field, NO_TEXT_ASSIST, primaryButton } from "../ui/inputs";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { bumpTelegram, telegramVersion } from "./telegram";

type Step = "phone" | "code" | "password";

/** Settings › Apps › Telegram: sign in with a phone number, a code, and the password if any. */
export function TelegramSettings(): JSX.Element {
  const [status] = createResource(telegramVersion, () => commands.telegramStatus());
  const [step, setStep] = createSignal<Step>("phone");
  const [value, setValue] = createSignal("");
  const [hint, setHint] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const run = async (work: () => Promise<void>, failure: string) => {
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (cause) {
      setError(errorMessage(cause, failure));
    } finally {
      setBusy(false);
    }
  };

  const go = (next: Step) => {
    setValue("");
    setStep(next);
  };

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const entered = value().trim();
    if (!entered) return;
    switch (step()) {
      case "phone":
        void run(async () => {
          await commands.telegramSendCode(entered);
          go("code");
        }, t("Couldn't send the code."));
        break;
      case "code":
        void run(async () => {
          const next = await commands.telegramSignIn(entered);
          if (next.step === "password") {
            setHint(next.hint);
            go("password");
          } else {
            go("phone");
            bumpTelegram();
          }
        }, t("Couldn't sign in."));
        break;
      case "password":
        void run(async () => {
          await commands.telegramCheckPassword(value());
          go("phone");
          bumpTelegram();
        }, t("Couldn't sign in."));
        break;
    }
  };

  const signOut = () =>
    void run(async () => {
      await commands.telegramSignOut();
      bumpTelegram();
    }, t("Couldn't sign out."));

  return (
    <section class="flex flex-col gap-4">
      <p class="text-muted">
        {t(
          "Your chats, read and answered from Orbit. Orbit talks to Telegram from this computer: messages stay here, and the sign-in is kept in the system keychain.",
        )}
      </p>
      <Switch>
        <Match when={ready(status)?.available === false}>
          <p class="text-muted">{t("Telegram isn't available in this build.")}</p>
        </Match>
        <Match when={ready(status)?.signed_in}>
          <div class="flex items-center gap-3 rounded-tile border border-border bg-elev-2 px-3 py-2">
            <span class="flex-1">{t("Signed in to Telegram")}</span>
            <button type="button" class={dangerButton} disabled={busy()} onClick={signOut}>
              {t("Sign out")}
            </button>
          </div>
        </Match>
        <Match when={ready(status)}>
          <form class="flex flex-col gap-2" onSubmit={submit}>
            <label for="telegram-sign-in" class="text-row">
              <Switch>
                <Match when={step() === "phone"}>{t("Your phone number")}</Match>
                <Match when={step() === "code"}>
                  {t("The code Telegram just sent to your Telegram app")}
                </Match>
                <Match when={step() === "password"}>
                  {t("Your Telegram password (two-step verification)")}
                </Match>
              </Switch>
            </label>
            <div class="flex items-center gap-2">
              <input
                id="telegram-sign-in"
                {...NO_TEXT_ASSIST}
                type={step() === "password" ? "password" : step() === "phone" ? "tel" : "text"}
                inputMode={step() === "code" ? "numeric" : undefined}
                placeholder={
                  step() === "phone" ? "+33 6 12 34 56 78" : step() === "code" ? "12345" : ""
                }
                value={value()}
                onInput={(event) => setValue(event.currentTarget.value)}
                class={`${field} w-64`}
              />
              <button type="submit" class={primaryButton} disabled={busy() || !value().trim()}>
                {step() === "phone" ? t("Send code") : t("Sign in")}
              </button>
            </div>
            <Show when={step() === "password" && hint()}>
              <p class="text-meta text-muted">{t("Hint: {hint}", { hint: hint() ?? "" })}</p>
            </Show>
            <Show when={step() !== "phone"}>
              <button
                type="button"
                class="w-fit text-meta text-muted hover:text-text"
                onClick={() => go("phone")}
              >
                {t("Use another number")}
              </button>
            </Show>
          </form>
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
