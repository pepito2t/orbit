# 0081. Chat media keep their name, and an expired one is asked from the phone again

Date: 2026-12-15 · Status: accepted

## Context

Media of WhatsApp and Telegram messages could only be saved from the photo viewer, under a name made of ids (ADR 0053), and received documents had no action at all. File names come from strangers. WhatsApp's servers also drop media after a few weeks, so photos of the history synced at pairing often could not be downloaded.

## Decision

- Each cached media gets a folder of its own, `<app cache>/message-media/<network>-<chat>-<message>/`, holding the file under its real name made safe; a media without a name gets the network and the time it was sent. The window names a media by that folder (its key), never by a path. Files kept by an older Orbit directly in the cache age out as before.
- Safe names, writing without overwriting, the "downloaded from the Internet" mark and the list of types that open without asking are shared with mail attachments (ADR 0077), in `received_files.rs`.
- Downloading or opening a WhatsApp media its servers no longer have asks the user's phone to upload it again, as WhatsApp Web does. Only when the user clicks: a chat that merely shows old photos sends nothing to the phone.

## Consequences

- Photos, videos, stickers, audio and documents go to Downloads in one click, and a program disguised as a document asks for confirmation before it opens.
- The phone has to be online to bring back an expired WhatsApp media, and it can refuse when it deleted the file.
- Media still go through memory while they download, up to 100 MB on Telegram; the copy to Downloads does not.
