import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { BlockKind } from "../bindings";
import { MetaRow, wordCount } from "./MetaRow";

afterEach(clearMocks);

const block = (kind: BlockKind) => ({
  id: "d1",
  kind,
  title: "Pricing model",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  archived_at: null,
  done_at: null,
});

const USER = { github_id: 1, login: "sam", name: "Sam Ortiz", email: null, avatar: null };

describe("MetaRow", () => {
  it("credits the signed-in user and reveals the doc's file from its vault pill", async () => {
    const revealed: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "current_user") return USER;
      if (command === "reveal_doc_source") revealed.push(args);
      return null;
    });
    render(() => <MetaRow block={block("doc")} markdown="Three tiers" vaultName="Work" />);
    expect(await screen.findByText(/^You edited/)).toBeTruthy();
    expect(screen.getByText("SO")).toBeTruthy();
    expect(screen.getByText("2 words")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Work" }));
    await waitFor(() => expect(revealed).toEqual([{ id: "d1" }]));
  });

  it("names Orbit as the source of a native doc", async () => {
    mockIPC((command) => (command === "current_user" ? USER : null));
    render(() => <MetaRow block={block("doc")} markdown="" vaultName={null} />);
    expect(await screen.findByRole("button", { name: "Orbit" })).toBeTruthy();
  });

  it("names nobody when no one is signed in, nor for blocks edited elsewhere", async () => {
    const asked: string[] = [];
    mockIPC((command) => {
      asked.push(command);
      return null;
    });
    render(() => <MetaRow block={block("doc")} markdown={undefined} vaultName={undefined} />);
    render(() => <MetaRow block={block("issue")} markdown={undefined} vaultName={undefined} />);
    await waitFor(() => expect(asked).toEqual(["current_user"]));
    await Promise.resolve();
    expect(screen.getAllByText(/^Edited/)).toHaveLength(2);
    expect(screen.queryByText(/^You edited/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("wordCount", () => {
  it("counts the words a reader sees, not link targets or Markdown marks", () => {
    expect(wordCount("## Risks\n\n- **Support load**: two [Priya Shah](orbit://block/1).")).toBe(6);
    expect(wordCount("")).toBe(0);
    expect(wordCount("- [ ] —")).toBe(0);
  });
});
