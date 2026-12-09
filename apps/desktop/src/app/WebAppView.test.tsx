import { render, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, expect, it } from "vitest";
import { dismissToast, showToast } from "./state";
import { WebAppView } from "./WebAppView";
import { loadWebApps } from "./web-apps";

afterEach(() => {
  dismissToast();
  clearMocks();
});

it("hides the web app while an error toast is up, so the error can be read", async () => {
  const calls: string[] = [];
  mockIPC((command) => {
    calls.push(command);
    if (command === "web_apps")
      return [{ id: "a", name: "Slack", url: "https://app.slack.com/", icon: null }];
    return null;
  });
  await loadWebApps();
  render(() => <WebAppView id="a" focused={false} />);
  await waitFor(() => expect(calls).toContain("show_web_app"));

  showToast("Saved", "success");
  expect(calls).not.toContain("hide_web_app");

  showToast("Couldn't save.", "error");
  await waitFor(() => expect(calls).toContain("hide_web_app"));

  calls.length = 0;
  dismissToast();
  await waitFor(() => expect(calls).toContain("show_web_app"));
});
