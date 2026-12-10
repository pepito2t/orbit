import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type RepoEntry } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { errorMessage } from "./errors";

const FIELD =
  "h-8 rounded-md border border-border bg-bg px-2 text-sm text-text placeholder:text-muted focus:border-accent focus:outline-none";

/** Adds a repository that lives on another machine, reached with the user's own SSH setup. */
export function GitRemoteDialog(props: {
  open: boolean;
  onClose: () => void;
  onAdded: (entry: RepoEntry) => void;
}): JSX.Element {
  const [hosts] = createResource(
    () => props.open,
    () => commands.sshHosts().catch(() => [] as string[]),
  );
  const [host, setHost] = createSignal("");
  const [path, setPath] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);

  const add = async () => {
    if (busy() || !host().trim() || !path().trim()) return;
    setBusy(true);
    setFailure(null);
    try {
      props.onAdded(await commands.addRemoteGitRepo(host().trim(), path().trim()));
      setPath("");
    } catch (error) {
      setFailure(errorMessage(error, t("This folder isn't a Git repo.")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title={t("Remote repo over SSH")}
    >
      <form
        class="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <p class="text-muted">
          {t("Orbit runs git there through ssh, with your SSH config, keys and agent.")}
        </p>
        <input
          autofocus
          aria-label={t("Host")}
          placeholder={t("Host (alias or user@host)")}
          list="orbit-ssh-hosts"
          value={host()}
          onInput={(event) => setHost(event.currentTarget.value)}
          class={FIELD}
        />
        <datalist id="orbit-ssh-hosts">
          <For each={hosts() ?? []}>{(name) => <option value={name} />}</For>
        </datalist>
        <input
          aria-label={t("Path on that host")}
          placeholder={t("Path on that host (~/src/project)")}
          value={path()}
          onInput={(event) => setPath(event.currentTarget.value)}
          class={FIELD}
        />
        <Show when={failure()}>
          {(message) => (
            <p role="alert" class="text-danger">
              {message()}
            </p>
          )}
        </Show>
        <div class="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => props.onClose()}
            class="h-8 rounded-md border border-border px-3 text-muted hover:text-text"
          >
            {t("Cancel")}
          </button>
          <button
            type="submit"
            disabled={busy() || !host().trim() || !path().trim()}
            class="h-8 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
          >
            {busy() ? t("Connecting…") : t("Add")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
