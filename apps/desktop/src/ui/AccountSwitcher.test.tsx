import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import { AccountSwitcher, cycleAccount } from "./AccountSwitcher";

const accounts = [
  { id: "a", name: "Thomas", detail: "thomas@gmail.com", badge: 3 },
  { id: "b", name: "Travail", detail: "thomas@boite.ch" },
];

describe("AccountSwitcher", () => {
  it("switches between all accounts and one account", () => {
    const [selected, setSelected] = createSignal<string | null>(null);
    render(() => (
      <AccountSwitcher
        accounts={accounts}
        selected={selected()}
        onSelect={setSelected}
        label="Comptes"
      />
    ));
    expect(
      screen.getByRole("button", { name: "Tous les comptes" }).getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "thomas@boite.ch" }));
    expect(selected()).toBe("b");
    expect(screen.getByText("3")).toBeTruthy();
  });

  it("is hidden with a single account", () => {
    render(() => (
      <AccountSwitcher
        accounts={accounts.slice(0, 1)}
        selected={null}
        onSelect={() => {}}
        label="Comptes"
      />
    ));
    expect(screen.queryByRole("button", { name: "Tous les comptes" })).toBeNull();
  });

  it("cycles with wrap-around", () => {
    expect(cycleAccount(accounts, null, 1)).toBe("a");
    expect(cycleAccount(accounts, "b", 1)).toBe(null);
    expect(cycleAccount(accounts, null, -1)).toBe("b");
  });
});
