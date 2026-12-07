import LogOut from "lucide-solid/icons/log-out";
import { createResource, createSignal, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { Avatar } from "../ui/Avatar";
import { ready } from "./blocks";

/** Who is signed in. Signing out returns to the welcome screen; the workspace stays. */
export function AccountSettings(): JSX.Element {
  const [user] = createResource(() => commands.currentUser());
  const [error, setError] = createSignal<string | null>(null);

  const signOut = async () => {
    try {
      await commands.signOut();
      window.location.reload();
    } catch (failure) {
      console.error("sign_out failed", failure);
      setError("Impossible de se déconnecter.");
    }
  };

  return (
    <section class="flex flex-col gap-4">
      <Show when={ready(user)}>
        {(current) => (
          <div class="flex items-center gap-3 rounded-lg border border-border p-4">
            <Avatar name={current().name ?? current().login} src={current().avatar} size={40} />
            <div class="flex min-w-0 flex-1 flex-col">
              <span class="truncate font-medium">{current().name ?? current().login}</span>
              <span class="truncate text-xs text-muted">
                @{current().login}
                {current().email ? ` · ${current().email}` : ""}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void signOut()}
              class="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-muted hover:text-text"
            >
              <LogOut size={14} /> Se déconnecter
            </button>
          </div>
        )}
      </Show>
      <p class="text-xs text-muted">
        Compte Orbit relié à GitHub. Tes données restent sur cet appareil ; la synchronisation entre
        appareils utilisera ce compte.
      </p>
      <Show when={error()}>
        <p role="alert" class="text-xs text-danger">
          {error()}
        </p>
      </Show>
    </section>
  );
}
