import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./theme/styles.css";
import { createResource, ErrorBoundary, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { App } from "./app/App";
import { StartupError } from "./app/StartupError";
import { commands } from "./bindings";
import { applyTheme } from "./theme/theme";

async function loadStartupError(): Promise<string | null> {
  try {
    return await commands.startupError();
  } catch (error) {
    // Plain browser (`vite dev`): no backend to ask, so start the shell anyway.
    console.warn("startup_error unavailable", error);
    return null;
  }
}

function Root(): JSX.Element {
  const [startupError] = createResource(loadStartupError);
  return (
    <Show when={startupError.state === "ready"}>
      <Show
        when={startupError()}
        fallback={
          <ErrorBoundary
            fallback={(error) => {
              console.error("Unexpected UI error", error);
              return (
                <StartupError message="Une erreur inattendue a arrêté l'interface. Relance l'app ; tes données sont intactes." />
              );
            }}
          >
            <App />
          </ErrorBoundary>
        }
      >
        {(message) => <StartupError message={message()} />}
      </Show>
    </Show>
  );
}

applyTheme();

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing from index.html");
render(() => <Root />, root);
