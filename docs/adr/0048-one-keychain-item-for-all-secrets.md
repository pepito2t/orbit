# 0048 — One keychain item for all secrets

## Context

Orbit kept each secret in its own keychain item (service `dev.orbit.workspace.mail`, one account name per key): mail passwords and Google refresh tokens (`<account id>`), CalDAV passwords (`<account id>:caldav`), the Google client secret (`google:client_secret`), forge tokens (`forge:<id>`, `github:token`), AI keys (`ai:<id>`), the sync session (`sync:refresh:<url>`) and the Telegram session (`telegram:session`). All of them go through the `Secrets` trait in `mail/secrets.rs`, the only user of the `keyring` crate.

Release builds are ad-hoc signed (`docs/RELEASING.md`: no Apple Developer certificate), so each update is a new code identity for macOS, which then asks for the login password once per item the app reads. A user with a few accounts got an avalanche of prompts after every update.

## Decision

- On macOS, every secret lives in one keychain item, account name `orbit:vault`, holding a JSON map key → secret (`Vault` in `mail/secrets.rs`). It is read on the first secret access, never at start-up and never on the main thread (only async commands and background syncs read secrets). Each write saves the whole map, under one lock, and updates memory only once the keychain accepted it.
- Secrets from older versions move in lazily: a key missing from the map is looked up in its own item; when found it is copied into the map, the map is written, and only then is the old item deleted. A refused read or a failed write keeps the old item, to be tried again. The set of keys does not need to be known ahead (the keychain cannot list them portably), and a key with no old item is looked up once per launch. Deleting a secret also deletes its old item, so it cannot come back.
- An unreadable vault (refused prompt, bad JSON) is an error, never an empty map: nothing is written over it.
- Windows and Linux keep one item per secret (`CachedSecrets`). Windows caps a generic credential at 2560 bytes, which the map exceeds with a few OAuth tokens and the Telegram session; chunking would add failure modes for no gain, since neither platform asks again after an update. A Windows secret longer than keyring's UTF-16 encoding allows (1280 characters) is written as UTF-8, padded to an odd length so it never reads as an older UTF-16 item: up to 2559 bytes.

## Consequences

- After an update, macOS asks once (for `orbit:vault`); "Always Allow" covers that version.
- The first launch of this version still asks once per old item read, one last time, as secrets move into the vault. Items never read again (a removed account's leftovers) stay where they are.
- A corrupted vault item blocks every secret on macOS until it is fixed or removed in Keychain Access; the error says so in the logs.
