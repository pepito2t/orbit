import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dismissToast, showError, showSuccess, toast } from "../app/state";
import { List } from "./List";

afterEach(() => dismissToast());

const list = (state: { loading?: boolean; error?: string | null; onRetry?: () => void }) => (
  <List
    items={[] as string[]}
    label="Docs"
    selectedIndex={0}
    onSelect={() => {}}
    renderRow={(item) => <span>{item}</span>}
    empty={<p>Aucun doc.</p>}
    {...state}
  />
);

describe("loading and error states", () => {
  it("shows grey rows while a list loads, then its error with a retry", () => {
    const { unmount } = render(() => list({ loading: true }));
    expect(screen.getByRole("status", { name: "Chargement : Docs" })).toBeTruthy();
    expect(screen.queryByText("Aucun doc.")).toBeNull();
    unmount();

    const retry = vi.fn();
    render(() => list({ loading: true, error: "Hors ligne.", onRetry: retry }));
    expect(screen.getByRole("alert").textContent).toContain("Hors ligne.");
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("tells successes and errors apart, in words the user can act on", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    showSuccess("Commit créé");
    expect(toast()).toEqual({ message: "Commit créé", tone: "success" });
    showError(
      { kind: "Invalid", message: "Le push a été refusé : pull d'abord." },
      "Push impossible.",
    );
    expect(toast()).toEqual({ message: "Le push a été refusé : pull d'abord.", tone: "error" });
    showError({ kind: "Internal" }, "Push impossible.");
    expect(toast()?.message).toMatch(/^Push impossible\. Erreur interne/);
  });
});
