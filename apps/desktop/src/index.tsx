import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./theme/styles.css";
import { createResource, ErrorBoundary, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { AgentWindow } from "./app/AgentWindow";
import { App } from "./app/App";
import { registerFileEmbeds, registerInlineBases } from "./app/file-embeds";
import { GuideDialog } from "./app/Guide";
import { flushSavesOnQuit } from "./app/pending-saves";
import { StartupError } from "./app/StartupError";
import { showToast } from "./app/state";
import { WelcomeScreen } from "./app/WelcomeScreen";
import type { OrbitUser } from "./bindings";
import { commands } from "./bindings";
import { locale, t } from "./i18n";
import { loadSettingsFile, watchSettingsFile } from "./settings/settings-file";
import { applyAppearance } from "./theme/appearance";
import { applyTheme } from "./theme/theme";
import { OrbitLoader } from "./ui/Feedback";

async function loadStartupError(): Promise<string | null> {
  try {
    return await commands.startupError();
  } catch (error) {
    // Plain browser (`vite dev`): no backend to ask, so start the shell anyway.
    console.warn("startup_error unavailable", error);
    return null;
  }
}

/** `undefined`: no backend (plain browser, `vite dev`), so no sign-in to ask for. */
async function loadUser(): Promise<OrbitUser | null | undefined> {
  try {
    return await commands.currentUser();
  } catch (error) {
    console.warn("current_user unavailable", error);
    return undefined;
  }
}

/** The app opens only once someone is signed in with GitHub. */
function SignedIn(props: { children: JSX.Element }): JSX.Element {
  const [user, { mutate }] = createResource(loadUser);
  return (
    <Show when={user.state === "ready"} fallback={<OrbitLoader label={t("Opening Orbit…")} />}>
      <Show
        when={user() !== null}
        fallback={<WelcomeScreen onSignedIn={(signed) => mutate(signed)} />}
      >
        {props.children}
      </Show>
    </Show>
  );
}

function Root(): JSX.Element {
  const [startupError] = createResource(loadStartupError);
  return (
    <Show
      when={startupError.state === "ready"}
      fallback={<OrbitLoader label={t("Opening Orbit…")} />}
    >
      <Show
        when={startupError()}
        fallback={
          <ErrorBoundary
            fallback={(error) => {
              console.error("Unexpected UI error", error);
              return (
                <StartupError
                  message={t(
                    "An unexpected error stopped the interface. Restart the app; your data is safe.",
                  )}
                />
              );
            }}
          >
            <SignedIn>
              <App />
            </SignedIn>
            <GuideDialog />
          </ErrorBoundary>
        }
      >
        {(message) => <StartupError message={message()} />}
      </Show>
    </Show>
  );
}

applyTheme();
applyAppearance();
document.documentElement.lang = locale();
loadSettingsFile().catch((error: unknown) => console.warn("cannot read settings.json", error));
watchSettingsFile((problem) =>
  showToast(
    t("settings.json has an error; the last good settings stay: {problem}", { problem }),
    "error",
  ),
);

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing from index.html");
const detachedAgent = new URLSearchParams(window.location.search).get("view") === "agent";
if (!detachedAgent) {
  flushSavesOnQuit();
  registerFileEmbeds();
  registerInlineBases();
}
render(() => (detachedAgent ? <AgentWindow /> : <Root />), root);
