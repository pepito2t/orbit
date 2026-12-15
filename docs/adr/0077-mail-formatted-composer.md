# 0077. Mail: a formatted composer, sent as text and HTML

Date: 2026-12-15 · Status: accepted

## Context

The composer was a text area and mail went out as `text/plain`. Replies to HTML mail lost the original's formatting, and an HTML draft taken up from the server became plain text.

## Decision

- The composer is a TipTap editor with its own small set of extensions (`editor/mail-editor.ts`), apart from the notes' one: no Markdown, sync, embeds or mentions. No new dependency. One line of the message is one paragraph without margins, so the text version has exactly the lines shown.
- The page builds both versions from the editor's HTML (`app/mail-body.ts`): styles are written on the elements, and the text is derived from the same document. When nothing is formatted (lines, a plain quote, bare links), `Draft.html` is `None` and the mail stays `text/plain`. Otherwise `orbit-mail` builds `multipart/alternative`, inside `multipart/mixed` with attachments.
- Pasted pictures live in the HTML as `data:` addresses, in drafts and in the outbox too. `orbit-mail` moves them to `cid:` parts (`multipart/related`) when it builds the message; parsing already does the reverse, so a server draft gets them back. Dropped files stay attachments. A picture from the web is never inserted.
- The original of an HTML mail is quoted in `<blockquote type="cite">` after the reader's sanitizer, with tracking pixels (hidden, or 2 px and under) removed and its `<style>` rules written on the elements, so they can't restyle the reply. The editor holds it as one block, shown in the reader's sandboxed frame with web images blocked. "Edit the quote" turns it into editable content, dropping what the editor can't hold. An original in plain text is quoted as editable lines.
- The box under a conversation stays plain text, as in the mockup; its quote keeps the original's formatting.

## Consequences

- Drafts and queued messages saved before this read as before: `html` is optional, and text is turned into lines.
- The original's other web images stay in the quote as links to the web: the recipient's mail app decides whether to load them.
- An older WebKit without constructable stylesheets (before Safari 16.4) quotes without the `<style>` rules.
- Tables and colours of a draft written elsewhere are lost outside its quotes; the composer says so.
