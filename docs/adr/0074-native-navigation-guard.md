# 0074. Orbit's windows never navigate away: a native navigation guard

Date: 2026-12-15 · Status: accepted

## Context

Links in HTML mails opened nothing on macOS (#320). The mail frame is sandboxed without `allow-scripts` (ADR 0059), and Orbit caught clicks with a listener the parent attached to the frame's document. Until WebKit commit 64114422f6 ("Events should be dispatched to nodes inside a sandboxed iframe", November 2026), WebKit did not run any JS listener on a document whose frame cannot run scripts, so the click went to its default action: the frame tried to load the page, which the app's CSP (`default-src 'self'`) blocked. WebView2 runs the listener, so Windows worked. Any other link that reaches its default action in an Orbit window would also try to load inside the app.

## Decision

- An app-level Tauri plugin (`links::navigation_guard`) decides every navigation of Orbit's own windows, through `on_navigation` (wry: WKWebView's `decidePolicyForNavigationAction`, which macOS calls for every frame, iframes included; WebView2's `NavigationStarting`, main frame only).
  - Orbit's pages (`tauri://localhost`, `http(s)://tauri.localhost`, the dev server in development) and in-frame documents (`about:`, `blob:`, `data:`) load.
  - `http(s)` pages are cancelled and opened in the default browser.
  - `mailto:` is cancelled and the window's composer opens prefilled (`orbit://mailto` event).
  - Anything else (files, custom schemes) is cancelled.
- The meeting window (Google Meet) keeps its own handler and is skipped.
- The parent click listener stays: it handles the click where it runs (WebView2, newer WebKit) and cancels the default action, so a link never opens twice.
- The mail sanitizer drops `target` from links, so a click navigates the frame (caught by the guard), never a popup.

## Consequences

- Mail links work on macOS without giving the mail frame scripts or popups.
- On Windows the guard does not see iframe navigations (WebView2 reports them as `FrameNavigationStarting`); the click listener covers the mail there.

## Amendment, 2026-12-17

The guard alone never saw mail links on macOS: WebKit checks the app's CSP for the frame (`PolicyChecker::checkNavigationPolicy`) before it asks the app, and `default-src 'self'` refused every web page there. `tauri.macos.conf.json` now adds `frame-src 'self' http: https: mailto:`, so the request reaches the guard, which cancels it and opens the browser. It is macOS only: on Windows the guard does not see frames, so the CSP stays the barrier there. Checked in WebKit 27.2 with the mail's frame: refused before, requested after.
