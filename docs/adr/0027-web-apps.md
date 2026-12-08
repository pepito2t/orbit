# 0027 — Web apps: sites in the rail, each in its own webview

- Status: accepted
- Date: 2026-12-08

## Context

Slack, Discord and many other tools exist only as websites, or as desktop apps that wrap a website. Users want them next to their mail and tasks, with an icon in the rail and an unread badge, without the sites ever seeing Orbit's data. Slack and Discord refuse to be framed (`X-Frame-Options`, `frame-ancestors`), so an `<iframe>` in Orbit's page cannot work. A separate window per site would break the one-window layout. Orbit does not search these sites or give them to the agent.

## Decisions

- **One native child webview per site inside the main window.** This uses Tauri 2's multi-webview API (`Window::add_child`, behind the `unstable` Cargo feature). The webview is created the first time the site is opened. Leaving the site hides it, and coming back shows it as it was. A removed site's webview is closed. Sites are not unloaded after a while: that would cost a timer and a setting, and a hidden WKWebView already uses little.
- **The page keeps the layout.** A web app is a route (`{ type: "web", id }`), so it works in splits and in history, and the layout restores it at launch. Its pane holds a placeholder element, and Rust lays the native webview over that element's rectangle (CSS pixels, which are logical pixels since text size is CSS-only). A `ResizeObserver` follows layout changes. Native views draw above the page, so the webview hides while any dialog is in the DOM (palette, Settings, notification center); a `MutationObserver` watches for `role="dialog"`.
- **Each site keeps its own cookies and storage, across restarts.** macOS and Windows use `profile_identifier` with the web app's UUID: a `WKWebsiteDataStore` (macOS 14+) or a WebView2 profile. Linux has no profiles, so each site gets its own data directory, `<app data>/web-apps/<id>`. Removing a site deletes its profile or directory, which signs it out.
- **Remote pages get no IPC.** Tauri checks the ACL for every call from a non-local origin, and Orbit has no capability with `remote` URLs, so a site's calls are all refused (a test page in a child webview had `app_info` and the event plugin rejected). Orbit has no app ACL manifest, so its own commands are open to any *local* page. Two rules keep a site from becoming local. First, its navigations are limited to `http`, `https`, `about`, `blob` and `data`, and never to Orbit's own origins: `tauri://`, `tauri.localhost` and `ipc.localhost` on Windows, and the dev server. Second, capabilities now match webview labels (`webviews: ["main", "agent"]`) instead of windows, so core and plugin permissions don't extend to a child webview of the main window. Orbit injects no script into these pages.
- **Drops.** With `unstable`, every webview is a window child, and file drops arrive as webview events, not window events. `DroppedPaths` now listens with `on_webview_event`, and only for Orbit's own webviews. Web apps turn Tauri's drop handler off, so a file dropped on Slack is uploaded by Slack and never becomes a path Orbit trusts.
- **Links.** New windows (`target=_blank`, `window.open`) stay inside Orbit only for the site itself (same last two host labels), `about:blank`, and Google, Apple and Microsoft sign-in pages. Those open as native popups that share the opener's data store, so OAuth popups keep working. Any other new window, and `mailto:` links, open in the user's default apps. Top-level navigations are not filtered by domain, because single sign-on redirects to arbitrary identity providers.
- **Badges come from the page title.** Tauri exposes `on_document_title_changed` (wry's title observer on all desktop platforms). `(3) …` gives a count, and a leading `*` or `•` gives a dot. Rust keeps the result per site, emits `web-apps-unread` when it changes, and `badge_counts` returns it in `web_apps`. The rail shows it like other badges and hides it while the site is on screen. The site clears its own title once read, so no "seen" count is kept.
- **Icons.** When a site is added, Rust fetches the page, takes its `apple-touch-icon` or `rel="icon"` link (else `/favicon.ico`), and stores it as a `data:` URL of 256 KB at most. The CSP (`img-src 'self' data:`) stays unchanged. Without an icon, the rail shows a letter tile (Discord uses its Simple Icons logo).
- **User agent.** On macOS, a Safari user agent is set, because sites reject WKWebView's default one as an unknown browser. WebView2 and WebKitGTK keep theirs.
- **Keyboard (macOS).** A focused web page takes ⌘ shortcuts before Orbit's page sees them. An enabled menu item takes them before any webview (measured: ⌘K reached the menu and not the page). A disabled one lets them through. A "Go" menu, added to Tauri's default menu (which keeps Edit › Copy/Paste), carries ⌘K (palette), ⌘J (agent) and ⌘, (Settings). These items are enabled only while a web app is on screen. Choosing one focuses Orbit's page and runs the app command with that id. Otherwise Orbit's keymap, with the user's overrides, works as before.
- **The main window is looked up as a `Window`.** Once it holds a second webview, `get_webview_window("main")` returns `None`. The tray, glass, Dock badge and "Orbit in front" checks use `get_window` instead.
- Web apps live in the `web_apps` setting (JSON, no migration). Commands: `web_apps`, `add_web_app`, `remove_web_app`, `set_web_app_order`, `show_web_app`, `hide_web_app`.

## Limits

- **Windows and Linux: Orbit's shortcuts don't work while a site has the keyboard.** They have no app menu to carry them (an app menu would add a menu bar to every window). Click the rail or the page outside the site.
- On macOS, while a site is on screen, ⌘K, ⌘J and ⌘, always go to Orbit (Slack's and Discord's own ⌘K switcher can't be reached), and those three keys ignore the user's key overrides.
- macOS 13 and older have no per-site data store: the sites share WebKit's default store, so they stay signed in but are not isolated from each other.
- A site opened in two splits at once is shown in only one; leaving either hides it.
- Popups a site may open (its own pages, sign-in, `about:blank`) are plain native windows that Orbit's navigation rules don't cover. One could load Orbit's page, but the site can't script it because it is another origin. On Windows, wry filters top-level navigations only, not frames.
- While a site is on screen, the "Go" shortcuts also work from the detached agent window and bring the main window's palette.
- Badges appear only for sites opened since Orbit started. Downloads from the sites are not handled yet.
- The menu items' labels are in English, like Tauri's default menu.
- Not verified: signing in to real Slack and Discord accounts, Google sign-in inside them, whether they accept the user agent, and runtime behavior on Windows and Linux (CI compiles both).
