# 0059. HTML mail in a sandboxed frame, sanitized with DOMPurify

Date: 2026-12-12 · Status: accepted

## Context

The reader showed only the text of a message (#194). Most commercial mail is HTML: its text part is often blank or a one-line stub ("view in your browser"), and a text version of the HTML loses links, images and layout. Mail HTML is hostile input: scripts, forms posing as logins, tracking pixels, CSS that could restyle the app.

## Decision

- Sync keeps the HTML part (`mail_messages.html`, migration 0038) next to the text. Inline `cid:` images are replaced by `data:` URIs from the message's parts at parse time, so the stored HTML stands alone. `body` stays plain text (the HTML converted when the text part is blank): previews, search, quoting and the agent keep using it.
- The reader sanitizes on the client with **DOMPurify** (one new dependency): the house rule for client-side HTML, maintained, fast, and it works on the DOM the frame will render, so parser differences between sanitizer and renderer cannot be exploited. Scripts, event handlers, forms and inputs, frames, `<base>`, `<link>` and `<meta>` are removed. A Rust sanitizer (ammonia) was the alternative; it would sanitize once at sync, but with html5ever's parse rather than the webview's, and changing rules would need a resync.
- The result goes into an `<iframe srcdoc>` with `sandbox="allow-same-origin"` and **no** `allow-scripts`, `allow-forms`, `allow-popups` or `allow-top-navigation`: nothing from the mail runs, submits, opens windows or navigates. `allow-same-origin` lets Orbit (not the mail) read the frame's height and catch link clicks; it is safe only because scripts are off, so `allow-scripts` must never be added next to it.
- A Content-Security-Policy `<meta>` in the frame: `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:` (+ `https:` once allowed), `form-action 'none'`. It sits on top of the app's own policy, which the frame inherits.
- Web images (`<img>`, `srcset`, `background`, CSS `url()`) are blocked by that policy, so no tracking pixel reaches the sender. A "Load images" bar shows them for that message. No per-sender memory yet.
- Links open in the default browser through `open_external` (web addresses only); every click in the frame is cancelled, so the frame never navigates.
- The mail is drawn on a light sheet (the light theme's surface) inside the dark card, as other mail clients do: senders design for white, and inverting their colours breaks logos and charts.

## Consequences

- Messages synced before this change have no stored HTML and keep their text view; the raw message is not kept, so they are not converted.
- Messages over the 10 MB cap (`MAX_MESSAGE_BYTES`) are still headers only; newsletters are far below it.
- Plain text mail keeps the text view.
