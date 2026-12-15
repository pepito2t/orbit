import { fireEvent, render, screen } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import { RecipientInput } from "./MailRecipients";

const CONTACTS = [
  { name: "Priya Shah", address: "priya@example.com" },
  { name: "Paul Martin", address: "paul@example.com" },
  { name: null, address: "pat@example.org" },
];

function setup(initial = "") {
  const [value, setValue] = createSignal(initial);
  render(() => (
    <RecipientInput label="To" value={value()} onChange={setValue} contacts={CONTACTS} />
  ));
  return { value, input: screen.getByRole("combobox", { name: "To" }), user: userEvent.setup() };
}

describe("RecipientInput", () => {
  it("suggests contacts by name or address and picks one with the keyboard", async () => {
    const { value, input, user } = setup();
    await user.type(input, "pa");
    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "Paul Martinpaul@example.com",
      "pat@example.org",
    ]);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(value()).toBe("pat@example.org");
    expect(screen.queryByRole("listbox")).toBeNull();

    await user.type(input, "shah");
    await user.keyboard("{Tab}");
    expect(value()).toBe("pat@example.org, Priya Shah <priya@example.com>");
    expect(screen.getByText("Priya Shah")).toBeTruthy();
  });

  it("picks a suggestion with the mouse and leaves chosen people out", async () => {
    const { value, input, user } = setup("Priya Shah <priya@example.com>");
    await user.type(input, "p");
    expect(screen.queryByText("priya@example.com")).toBeNull();
    fireEvent.mouseDown(screen.getByText("Paul Martin"));
    expect(value()).toBe("Priya Shah <priya@example.com>, Paul Martin <paul@example.com>");
  });

  it("makes chips on comma, splits a pasted list, flags invalid ones and removes the last on Backspace", async () => {
    const { value, input, user } = setup();
    await user.type(input, "ana@y.com,");
    expect(value()).toBe("ana@y.com");
    await user.click(input);
    await user.paste('"Doe, Jo" <jo@x.ch>; leo@z.io\nnot an address');
    expect(value()).toBe('ana@y.com, "Doe, Jo" <jo@x.ch>, leo@z.io, not an address');
    expect(screen.getByText("Doe, Jo")).toBeTruthy();
    expect(screen.getByTitle("Invalid address: not an address")).toBeTruthy();

    await user.keyboard("{Backspace}");
    expect(value()).toBe('ana@y.com, "Doe, Jo" <jo@x.ch>, leo@z.io');
    fireEvent.click(screen.getByRole("button", { name: "Remove ana@y.com" }));
    expect(value()).toBe('"Doe, Jo" <jo@x.ch>, leo@z.io');
  });

  it("keeps what is still being typed in the value, so sending includes it", async () => {
    const { value, input, user } = setup("ana@y.com");
    await user.type(input, "leo@z.io");
    expect(value()).toBe("ana@y.com, leo@z.io");
    expect(screen.getAllByRole("button", { name: /^Remove/ })).toHaveLength(1);
  });
});
