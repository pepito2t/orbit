import { describe, expect, it } from "vitest";
import {
  displayValue,
  inferType,
  parseProperties,
  setProperty,
  typeOfValue,
  valueFromInput,
} from "./front-matter";

const NOTE = `status: draft
# a comment kept as written
tags:
  - work
  - "q1"
due: 2026-01-31
done: false
`;

describe("front matter properties", () => {
  it("reads typed values, dates staying text", () => {
    const properties = parseProperties(NOTE);
    expect(properties).toEqual({
      status: "draft",
      tags: ["work", "q1"],
      due: "2026-01-31",
      done: false,
    });
    expect(typeOfValue("2026-01-31")).toBe("date");
    expect(typeOfValue("2026-01-31T09:30")).toBe("datetime");
    expect(typeOfValue("[[Plan]]")).toBe("link");
    expect(typeOfValue(3)).toBe("number");
    expect(typeOfValue(["a"])).toBe("list");
    expect(typeOfValue(true)).toBe("checkbox");
    expect(parseProperties("not: [closed")).toEqual({});
  });

  it("infers a column's type from its most common filled value", () => {
    expect(inferType([1, 2, "x", null])).toBe("number");
    expect(inferType([null, ""])).toBe("text");
  });

  it("changes only the lines of the key it sets", () => {
    const next = setProperty(NOTE, "tags", ["work", "q2"]);
    expect(next).toBe(NOTE.replace('  - "q1"', "  - q2"));
    expect(parseProperties(next).tags).toEqual(["work", "q2"]);
    expect(setProperty(NOTE, "done", false)).toBe(NOTE);
  });

  it("adds, empties, renames and removes keys", () => {
    expect(setProperty(NOTE, "owner", "Sam")).toBe(`${NOTE}owner: Sam\n`);
    expect(setProperty(NOTE, "status", null)).toBe(NOTE.replace("status: draft", "status:"));
    expect(setProperty(NOTE, "status", "draft", "state")).toBe(NOTE.replace("status:", "state:"));
    expect(setProperty(NOTE, "tags", undefined)).toBe(
      NOTE.replace('tags:\n  - work\n  - "q1"\n', ""),
    );
    expect(setProperty("", "link", "[[Plan]]")).toBe('link: "[[Plan]]"\n');
    expect(setProperty("a: 1\n", "a", undefined)).toBe("");
  });

  it("turns typed input into values and back", () => {
    expect(valueFromInput("number", "3,5")).toBe(3.5);
    expect(valueFromInput("list", "a, b,")).toEqual(["a", "b"]);
    expect(valueFromInput("link", "Plan")).toBe("[[Plan]]");
    expect(valueFromInput("text", "  ")).toBeNull();
    expect(displayValue(["[[Plan]]", "b"])).toBe("Plan, b");
  });
});
