import CircleAlert from "lucide-solid/icons/alert-circle";
import Lock from "lucide-solid/icons/lock";
import { createResource, createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { dangerButton, field, NO_TEXT_ASSIST, primaryButton } from "../ui/inputs";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { GuideLauncher } from "./Guide";
import { bumpTelegram, telegramVersion } from "./telegram";

type Step = "phone" | "code" | "password";

/** Settings › Apps › Telegram: sign in with a phone number, a code, and the password if any. */
export function TelegramSettings(): JSX.Element {
  const [status] = createResource(telegramVersion, () => commands.telegramStatus());
  const [step, setStep] = createSignal<Step>("phone");
  const [value, setValue] = createSignal("");
  const [phone, setPhone] = createSignal("");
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
    setError(null);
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
          setPhone(entered);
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

  const resend = () =>
    void run(async () => {
      await commands.telegramSendCode(phone());
      setValue("");
    }, t("Couldn't send the code."));

  const steps: { id: Step; label: string }[] = [
    { id: "phone", label: "Phone" },
    { id: "code", label: "Code" },
    { id: "password", label: "Two-step" },
  ];
  const stepIndex = () => steps.findIndex((entry) => entry.id === step());
  const link = "text-meta text-muted hover:text-text";

  return (
    <section class="flex flex-1 flex-col gap-3">
      <Switch>
        <Match when={ready(status)?.available === false}>
          <p class="text-muted">{t("Telegram isn't available in this build.")}</p>
        </Match>
        <Match when={ready(status)?.signed_in}>
          <div class="flex items-center gap-3 rounded-tile border border-border bg-elev-2 px-3 py-2.5">
            <span class="size-1.5 rounded-full bg-success" aria-hidden="true" />
            <span class="flex-1">{t("Signed in to Telegram")}</span>
          </div>
          <p class="text-meta text-muted">
            {t(
              "Your chats, read and answered from Orbit. Orbit talks to Telegram from this computer: messages stay here, and the sign-in is kept in the system keychain.",
            )}
          </p>
        </Match>
        <Match when={ready(status)}>
          <ol class="flex items-center gap-3 text-meta" aria-label={t("Sign-in steps")}>
            <For each={steps}>
              {(entry, index) => (
                <li
                  class="flex items-center gap-1.5"
                  aria-current={entry.id === step() ? "step" : undefined}
                  classList={{
                    "text-text": index() <= stepIndex(),
                    "text-muted": index() > stepIndex(),
                  }}
                >
                  <span
                    aria-hidden="true"
                    class="flex size-4.5 items-center justify-center rounded-full font-mono text-[0.625rem]"
                    classList={{
                      "bg-accent text-accent-contrast": index() <= stepIndex(),
                      "border border-border-strong text-muted": index() > stepIndex(),
                    }}
                  >
                    {index() + 1}
                  </span>
                  {t(entry.label)}
                </li>
              )}
            </For>
          </ol>
          <form class="flex flex-col gap-2" onSubmit={submit}>
            <label for="telegram-sign-in" class="text-row text-muted">
              <Switch>
                <Match when={step() === "phone"}>
                  {t("Your phone number")}
                  {": "}
                  {t("Telegram sends a code to your Telegram app.")}
                </Match>
                <Match when={step() === "code"}>
                  {t("The code Telegram just sent to your Telegram app")}
                </Match>
                <Match when={step() === "password"}>
                  {t("Your Telegram password (two-step verification)")}
                </Match>
              </Switch>
            </label>
            <div class="flex items-stretch gap-2">
              <span class="relative flex min-w-0 flex-1">
                <input
                  id="telegram-sign-in"
                  {...NO_TEXT_ASSIST}
                  type={step() === "password" ? "password" : step() === "phone" ? "tel" : "text"}
                  inputMode={step() === "code" ? "numeric" : undefined}
                  aria-invalid={error() !== null}
                  placeholder={
                    step() === "phone" ? "+33 6 12 34 56 78" : step() === "code" ? "12345" : ""
                  }
                  value={value()}
                  onInput={(event) => setValue(event.currentTarget.value)}
                  class={`${field} h-10 w-full pr-9 font-mono text-title`}
                  classList={{ "tracking-[0.4em]": step() === "code" }}
                />
                <Show when={error()}>
                  <CircleAlert
                    size={15}
                    aria-hidden="true"
                    class="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-danger"
                  />
                </Show>
              </span>
              <button
                type="submit"
                class={`${primaryButton} h-10 px-4`}
                disabled={busy() || !value().trim()}
              >
                {step() === "phone" ? t("Send code") : t("Sign in")}
              </button>
            </div>
            <Show when={error()}>
              <p role="alert" class="flex items-center gap-1.5 text-meta text-danger">
                <CircleAlert size={13} aria-hidden="true" class="shrink-0" />
                {error()}
              </p>
            </Show>
            <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
              <Show when={step() === "code"}>
                <button
                  type="button"
                  class="text-meta font-medium text-accent hover:underline"
                  disabled={busy()}
                  onClick={resend}
                >
                  {t("Resend code")}
                </button>
              </Show>
              <Show when={step() !== "phone"}>
                <button type="button" class={link} onClick={() => go("phone")}>
                  {t("Use another number")}
                </button>
              </Show>
              <GuideLauncher id="telegram" />
            </div>
            <Show when={step() !== "phone"}>
              <p class="flex items-start gap-2.5 rounded-tile bg-warning-soft px-3.5 py-2.5 text-meta text-text">
                <Lock size={13} aria-hidden="true" class="mt-0.5 shrink-0 text-warning" />
                <span>
                  {step() === "password"
                    ? t(
                        "Two-step verification is on for this account: enter your Telegram password to finish.",
                      )
                    : t(
                        "If two-step verification is on for this account, Orbit asks for your Telegram password right after this step.",
                      )}
                  <Show when={hint()}>
                    {" "}
                    <span>{t("Hint: {hint}", { hint: hint() ?? "" })}</span>
                  </Show>
                </span>
              </p>
            </Show>
          </form>
        </Match>
      </Switch>
      <Show when={error() && ready(status)?.signed_in}>
        <p role="alert" class="text-meta text-danger">
          {error()}
        </p>
      </Show>
      <footer class="mt-auto flex items-center gap-2 border-t border-border pt-4">
        <span class="flex-1 text-meta text-muted">{t("Session stays in the system keychain")}</span>
        <Show when={ready(status)?.signed_in}>
          <button type="button" class={dangerButton} disabled={busy()} onClick={signOut}>
            {t("Disconnect")}
          </button>
        </Show>
      </footer>
    </section>
  );
}
