import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { CodeSessionView } from "../bindings";
import { setLanguage } from "../i18n";
import { CodeSession, inputLine } from "./CodeSession";
import { handleCodeEvent } from "./code";

afterEach(() => {
  setLanguage("system");
  clearMocks();
});

const session: CodeSessionView = {
  id: "s1",
  title: "Corrige le parseur",
  agent: "claude",
  mode: "auto",
  repo: "/Users/me/Code/orbit",
  folder: "/Users/me/Code/orbit-orbit/corrige-le-parseur-abc123",
  branch: "orbit/corrige-le-parseur-abc123",
  items: [
    { type: "user", text: "Corrige le parseur" },
    { type: "text", text: "<img src=x onerror=alert(1)> Je regarde." },
    {
      type: "tool",
      id: "t1",
      name: "Bash",
      input: "cargo test",
      output: "1 failed",
      error: true,
    },
    { type: "file_edit", path: "src/parse.rs" },
    { type: "file_edit", path: "src/parse.rs" },
    { type: "denied", name: "Bash", input: "rm -rf target" },
    { type: "error", text: "Stopped.", detail: null },
  ],
  running: true,
  pending: [{ id: "call-1", name: "Bash", input: "pnpm test", target: null, before: null }],
  orchestrator_id: null,
};

describe("CodeSession", () => {
  it("shows what the agent did as text, the edited files once, and asks before acting", async () => {
    const answers: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "code_session") return session;
      if (command === "answer_code_call") answers.push(args);
      return null;
    });
    render(() => <CodeSession id="s1" />);
    const card = await screen.findByRole("alertdialog", { name: "Action to confirm" });
    expect(card.textContent).toContain("Claude Code asks to use Bash");
    expect(card.textContent).toContain("pnpm test");
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText(/Je regarde/).textContent).toContain("<img");
    // Once in the edited files, then each edit in the transcript.
    expect(screen.getAllByText("src/parse.rs")).toHaveLength(3);
    expect(screen.getByText("Automatic (no questions)")).toBeTruthy();
    expect(screen.getByText("Declined: Bash")).toBeTruthy();

    fireEvent.keyDown(card, { key: "n" });
    await waitFor(() => expect(answers).toEqual([{ id: "s1", callId: "call-1", approve: false }]));
  });

  it("streams text live, then stops on request", async () => {
    const stops: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "code_session") return session;
      if (command === "stop_code_session") stops.push(args);
      return null;
    });
    render(() => <CodeSession id="s1" />);
    await screen.findByRole("alertdialog");
    handleCodeEvent({ session_id: "s1", kind: "text", text: "En cours de " });
    handleCodeEvent({ session_id: "s1", kind: "text", text: "correction" });
    expect(await screen.findByText("En cours de correction")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(stops).toEqual([{ id: "s1" }]));
  });

  it("deletes the separate copy only when asked", async () => {
    const deletes: unknown[] = [];
    let deleted = false;
    mockIPC((command, args) => {
      if (command === "code_session") return { ...session, running: false, pending: [] };
      if (command === "delete_code_session") deletes.push(args);
      return null;
    });
    const user = userEvent.setup();
    render(() => <CodeSession id="s1" onDeleted={() => (deleted = true)} />);
    await user.click(await screen.findByRole("button", { name: "More actions" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Delete and remove the separate copy" }),
    );
    await user.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deletes).toEqual([{ id: "s1", removeWorktree: true }]));
    await waitFor(() => expect(deleted).toBe(true));
  });

  it("speaks French", async () => {
    setLanguage("fr");
    mockIPC((command) => (command === "code_session" ? session : null));
    render(() => <CodeSession id="s1" />);
    const card = await screen.findByRole("alertdialog", { name: "Action à confirmer" });
    expect(card.textContent).toContain("Claude Code demande à utiliser Bash");
    expect(screen.getByText("Automatique (aucune question)")).toBeTruthy();
    expect(screen.getByText("Fichiers modifiés")).toBeTruthy();
    expect(screen.getByText("Revoir les changements")).toBeTruthy();
    expect(screen.getByText("Arrêté.")).toBeTruthy();
  });

  it("sums a tool's input up in one line", () => {
    expect(inputLine('{\n  "file_path": "src/a.rs",\n  "old": 1\n}')).toBe("src/a.rs");
    expect(inputLine("cargo test\n--all")).toBe("cargo test");
    expect(inputLine("{ broken")).toBe("{ broken");
  });
});
