# 0045. Google Meet in Orbit: a locked meeting window, and Meet links from the Calendar API

Date: 2026-12-10 · Status: accepted

## Context

Calendar events already showed a Join button for Google's conference data and could add a Meet to an event (Calendar API `conferenceData.createRequest`, under the Calendar scope Orbit already asks for). Users want to join in one click wherever an event shows, start a meeting right now, and keep the call inside Orbit, with a small window that floats above other apps while they work.

## Decision

### Finding and creating Meet links

- **Links are found in the event, whatever its source.** Google's conference entry point or `hangoutLink` first; else the first `meet.google.com/abc-defg-hij` written in the location or description (`orbit_calendar::meet_link_in`). CalDAV and iCloud events, and invitations pasted by hand, get Join too. Non-Meet web addresses in the location still open from the reminder notification, in the browser.
- **An instant meeting is a 30-minute Calendar event starting now** on the user's primary Google calendar, created with `conferenceDataVersion=1` and a `hangoutsMeet` create request; the command returns its Meet link, which Orbit copies and offers to join.
- **No new OAuth scope.** The Meet REST API (`spaces.create`) would need `https://www.googleapis.com/auth/meetings.space.created`, so every existing Google account would have to reconnect. The Calendar route uses the `calendar` scope Orbit already asks for; an account without it gets the existing "Calendar permission missing: reconnect Google." The trade-off: the instant meeting shows in the calendar (where its notes can hang off it), which we accept.
- Only Google calendars create Meet links; any account's events get Join.

### The meeting window

- **A separate Tauri window, label `meeting`, loads `https://meet.google.com/...`** when Join is used on a Meet link and the setting `calendar.meetings.openIn` (in `settings.json`, ADR 0042) is not `"browser"`. One meeting window at a time: joining another meeting navigates it. Other links (Zoom, Teams…) always open in the browser.
- **The page gets no IPC.** Tauri checks every command from a remote origin against the capabilities, and no capability names the `meeting` window or a remote URL (`capabilities/default.json` lists `main` and `agent`; `updates.json` lists `main`), so Meet cannot invoke Orbit commands, listen to events or read anything of the workspace. Keep it that way: never add `meeting` or `remote.urls` to a capability.
- **Navigation is locked to Google.** `on_navigation` allows `https` on `google.com`, `gstatic.com`, `googleapis.com`, `googleusercontent.com`, `youtube.com` (sign-in's `accounts.youtube.com`) and their subdomains, Google's country domains (`google.fr`, `google.co.uk`, `google.com.br`: sign-in sets cookies there), plus `about:`, `blob:` and `data:` frames. Anything else is cancelled and opened in the system browser. `window.open` never opens a window: http(s) targets go to the browser.
- **Permissions are granted to Meet only.** The webview's permission handler allows camera, microphone and display capture when the page is `https://meet.google.com`, and denies everything else (geolocation, notifications, clipboard, media for other pages). The OS still asks once: macOS through `NSCameraUsageDescription` / `NSMicrophoneUsageDescription` (Info.plist) and the camera and audio-input entitlements, both already present; screen sharing goes through macOS's Screen Recording permission.
- **Meet must see a supported browser.** On macOS the window sends a Safari user agent (WKWebView is Safari's engine but its default user agent lacks `Version/… Safari/…`, which Meet requires). WebView2 on Windows already reads as Edge.
- **Signed in once, kept.** The window uses the default, persistent website data store (WKWebView's default store; WebView2's user data folder), so the Google sign-in done once in the meeting window lasts across launches. It is separate from the system browser's cookies.
- **Closing leaves the call, so Orbit asks first** ("Leave the meeting?"), then remembers the window's place.

### Floating

- The window switches between a normal window and a **floating mode**: kept above other apps (`set_always_on_top`), on every Space or virtual desktop (`set_visible_on_all_workspaces`), 360×220 by default, resizable. Each mode remembers its own size and position (physical pixels) in the database setting `meeting_window_geometry`; a collapsed size is not restored. The window floats exactly when it is on top: there is no other state to drift.
- **The switch lives on the page, without IPC**: an initialization script adds a small button over Meet and ⌘/Ctrl+Shift+F; both call `window.open("https://orbit.invalid/meeting/float")`, which the window's `on_new_window` handler recognises and turns into the toggle. The worst a page can do with it is float or dock its own window. The command palette's "Float the meeting window" does the same from Orbit.
- The window is never embedded in Orbit's main window, so there is no Detach step: it is already separate.

### Platforms

- **macOS**: in Orbit by default (WKWebView, macOS 12+ for the media-capture delegate wry uses).
- **Windows**: in Orbit by default (WebView2, Chromium).
- **Linux**: always the browser, and the setting is hidden. WebKitGTK as wry configures it does not enable media streams, and Meet refuses it as a browser.

## Consequences

- Meet stays a Google web page: if Google changes its browser checks or sign-in rules for embedded webviews, the browser remains one click away ("Open in browser" in the event details, or the setting).
- Third-party iframes inside Meet (some add-ons) are refused by the navigation lock and open in the browser instead.
- What needs a real Mac and Google account to confirm: Meet accepting the Safari user agent, the Google sign-in inside the window, camera/microphone prompts, `getDisplayMedia` in WKWebView (macOS 13+), and floating over full-screen apps.
