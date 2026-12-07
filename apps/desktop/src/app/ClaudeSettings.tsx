import Copy from "lucide-solid/icons/copy";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands as ipc } from "../bindings";
import { t } from "../i18n";
import { ready } from "./blocks";

const card = "rounded-lg border border-border bg-bg p-4";
const smallButton =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text";

export function CopyBlock(props: { label: string; text: string }): JSX.Element {
  const [copied, setCopied] = createSignal<"idle" | "done" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
      setCopied("done");
    } catch (error) {
      console.warn("clipboard write failed", error);
      setCopied("failed");
    }
  };
  return (
    <div class="flex flex-col gap-1.5">
      <div class="flex items-center justify-between">
        <span class="text-xs font-medium text-muted">{props.label}</span>
        <button type="button" class={smallButton} onClick={() => void copy()}>
          <Copy size={12} />
          {copied() === "done"
            ? t("Copied")
            : copied() === "failed"
              ? t("Couldn't copy")
              : t("Copy")}
        </button>
      </div>
      <pre class="overflow-x-auto rounded-md border border-border bg-elev-1 p-3 font-mono text-xs whitespace-pre-wrap break-all">
        {props.text}
      </pre>
    </div>
  );
}

const quote = (text: string) => `"${text.replace(/"/g, '\\"')}"`;

export function ClaudeSettings(): JSX.Element {
  const [info] = createResource(() => ipc.appInfo());
  return (
    <section class="flex flex-col gap-4">
      <div>
        <h3 class="font-medium">{t("Connect Claude to Orbit")}</h3>
        <p class="mt-1 text-muted">
          {t(
            "Orbit includes an MCP server. Claude Code, Claude Desktop or any MCP client (opencode…) can then search and read your docs and tasks, create tasks and docs, change a status or add text. The server only runs while the client launches it.",
          )}
        </p>
      </div>
      <Show when={info.error}>
        <p role="alert" class="text-danger">
          {t("Couldn't read the app location.")}
        </p>
      </Show>
      <Show when={ready(info)}>
        {(current) => (
          <>
            <CopyBlock
              label={t("Claude Code: paste into your terminal")}
              text={`claude mcp add orbit --scope user -- ${quote(current().executable_path)} --mcp --db ${quote(current().database_path)}`}
            />
            <CopyBlock
              label={t("Claude Desktop and other clients: mcpServers block")}
              text={JSON.stringify(
                {
                  mcpServers: {
                    orbit: {
                      command: current().executable_path,
                      args: ["--mcp", "--db", current().database_path],
                    },
                  },
                },
                null,
                2,
              )}
            />
          </>
        )}
      </Show>
      <div class={card}>
        <h4 class="mb-2 text-xs font-medium text-muted">{t("Exposed tools")}</h4>
        <ul class="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-xs">
          <For
            each={[
              "search_blocks",
              "read_block",
              "list_tasks",
              "create_task",
              "update_task",
              "create_doc",
              "append_to_doc",
            ]}
          >
            {(tool) => <li>{tool}</li>}
          </For>
        </ul>
        <p class="mt-3 text-xs text-muted">
          {t(
            "Claude never deletes anything. What it writes shows up in Orbit within a few seconds.",
          )}
        </p>
      </div>
    </section>
  );
}
