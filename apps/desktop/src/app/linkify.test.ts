import { describe, expect, it } from "vitest";
import { linkify } from "./linkify";

describe("linkify", () => {
  it("links mailto addresses", () => {
    expect(linkify("write to mailto:lea@x.ch.")).toEqual([
      { text: "write to " },
      { text: "mailto:lea@x.ch", href: "mailto:lea@x.ch" },
      { text: "." },
    ]);
  });

  it("links a URL in the middle of text", () => {
    expect(linkify("see https://a.io/x now")).toEqual([
      { text: "see " },
      { text: "https://a.io/x", href: "https://a.io/x" },
      { text: " now" },
    ]);
  });

  it("leaves trailing punctuation out of the URL", () => {
    expect(linkify("(go to https://a.io/x).")).toEqual([
      { text: "(go to " },
      { text: "https://a.io/x", href: "https://a.io/x" },
      { text: ")." },
    ]);
  });

  it("returns plain text when there is no URL", () => {
    expect(linkify("nothing here")).toEqual([{ text: "nothing here" }]);
  });

  it("links two URLs and prefixes bare www", () => {
    expect(linkify("www.a.io, http://b.io")).toEqual([
      { text: "www.a.io", href: "https://www.a.io" },
      { text: ", " },
      { text: "http://b.io", href: "http://b.io" },
    ]);
  });
});
