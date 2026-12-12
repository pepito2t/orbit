# 0053 — Message media are downloaded on demand and cached for 30 days

## Context

WhatsApp and Telegram messages showed their media as a word: Orbit never downloaded them (ADR 0047). Showing photos, stickers, videos and voice messages needs their bytes in the window, whose CSP allows `img-src 'self' data: https:` and nothing for audio or video, and no asset protocol is enabled.

## Decision

- Media download only when a chat shows them: photos and stickers when their bubble renders, videos when opened, audio at the first play. Files keep their card and download only when asked through the networks' own apps.
- WhatsApp keeps, per message, where its media lies and the keys to decrypt it (direct path, media key, hashes, length, MIME type) in the messages file, beside the sender's small JPEG preview; Telegram asks for the message again by id and downloads its media from the datacenter that stores it.
- Downloaded files go to `<app cache>/message-media/`, named from the network, chat and message ids. A file older than 30 days is removed at the next download, and a network's files when the user signs out of it. Downloads stop at 100 MB.
- The window gets a file as a `data:` URL up to 25 MB; larger ones are only opened with the system's app or saved. The CSP gains `media-src 'self' data:` for audio and video; images already allowed `data:`.
- Open and Save take the cached file's name, checked to be a plain name of an existing file in that folder, so the window never hands Orbit a path.

## Consequences

- Seen media stay on disk, readable by the user's account, for up to 30 days; signing out of a network removes its cached media, as a WhatsApp sign-out removes its messages.
- Opening a chat with many photos starts as many downloads at once.
- WhatsApp media the phone no longer keeps on the servers (old messages) can't be downloaded: asking the phone to upload them again is not built.
