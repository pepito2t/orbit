// @vitest-environment node
import { expect, it } from "vitest";
import tauriConfig from "../../src-tauri/tauri.conf.json";
import macosConfig from "../../src-tauri/tauri.macos.conf.json";

it("lets a mail's links reach the native navigation guard on macOS only", () => {
  const sources = macosConfig.app.security.csp["frame-src"].split(" ");
  expect(sources).toEqual(expect.arrayContaining(["http:", "https:", "mailto:"]));
  expect(tauriConfig.app.security.csp).not.toHaveProperty("frame-src");
});
