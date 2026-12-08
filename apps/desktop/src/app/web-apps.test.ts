import { describe, expect, it } from "vitest";
import type { WebApp } from "../bindings";
import { initialLayout, navigate, parseLayout, sameRoute } from "./layout";
import { presetOf, reorder } from "./web-apps";

const app = (id: string, url = `https://${id}.example.com`): WebApp => ({
  id,
  name: id,
  url,
  icon: null,
});

describe("web apps", () => {
  it("move one place at a time and stop at the ends", () => {
    const apps = [app("a"), app("b"), app("c")];
    expect(reorder(apps, "c", -1).map((entry) => entry.id)).toEqual(["a", "c", "b"]);
    expect(reorder(apps, "a", -1)).toBe(apps);
    expect(reorder(apps, "c", 1)).toBe(apps);
    expect(reorder(apps, "missing", 1)).toBe(apps);
  });

  it("recognise their preset by host", () => {
    expect(presetOf(app("s", "https://app.slack.com/client/T1"))?.name).toBe("Slack");
    expect(presetOf(app("x", "https://slack.example.com"))).toBeUndefined();
  });

  it("are routes that survive a restart", () => {
    const layout = navigate(initialLayout(), { type: "web", id: "w1" });
    const restored = parseLayout(JSON.parse(JSON.stringify(layout)));
    expect(restored.panes[0]?.history.at(-1)).toEqual({ type: "web", id: "w1" });
    expect(sameRoute({ type: "web", id: "w1" }, { type: "block", id: "w1" })).toBe(false);
    const broken = parseLayout({ panes: [{ id: "p", history: [{ type: "web", id: "" }] }] });
    expect(broken.panes[0]?.history).toEqual([{ type: "module", module: "home" }]);
  });
});
