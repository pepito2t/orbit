# 0055 — Drive uploads and the wider Google permission

- Status: superseded by [0091](0091-no-google-drive.md)
- Date: 2026-12-12
- Amends: 0033

## Context

Drive was read-only (ADR 0033, scope `drive.readonly`). Issue #169 adds uploading files and whole folders, the storage quota and a grid view. Uploading needs a Google permission that can write. Accounts already turned on hold `drive.readonly`, and Orbit must keep reading their Drive without error and ask for more only when the user wants to upload.

## Decisions

- **The scope becomes `https://www.googleapis.com/auth/drive`**, asked in place of `drive.readonly` whenever the user turns Drive on or reconnects it from Settings › Apps › Google Drive or a Drive notice. Alternatives rejected: `drive.file` covers only files Orbit created, so it cannot add files to a folder the user already has (Google answers "parent not found"), and `drive.readonly` plus `drive.file` would still fail on that parent. `drive.metadata`/`drive.appdata` do not fit either. `drive` is a restricted scope like `drive.readonly`, so Orbit's own Google client needs no new kind of verification: the same Google review and security assessment cover it.
- **Orbit only creates.** The permission also allows editing and deleting, but the code has no call that does either: uploads create files and folders, everything else reads. The privacy policy says so, and the consent text users see is Google's, not ours.
- **Two levels per account, read from the stored scopes** (`DriveAccess::Read` for `drive.readonly`, `Full` for `drive`). Reading works at both, so an existing account keeps working and nothing fails or asks anything at the next start. `can_upload` is true only at `Full`.
- **Existing accounts reconnect on demand, once.** Where an account has only `Read`, the Drive toolbar shows "Allow uploads" instead of "Upload"; it runs the same sign-in as "Turn on Drive" (`login_hint`, same account) asking for `drive`. Settings › Apps › Google Drive says "reading only" for such an account. The backend refuses an upload for a `Read` account with a clear sentence, so a stale window never reaches Google with a token that would answer 403.
- **A plain mail reconnect does not widen the permission.** `connect_google` asks again for exactly the Drive access the account already has (none, `Read` or `Full`). Only the explicit Drive buttons ask for `drive`. If the user unticks Drive on Google's page, the rest is saved and the account loses Drive, as in ADR 0033, with the same message.
- **Uploads are resumable and sequential.** A command takes only paths the user dropped or picked (the existing `DroppedPaths` allowlist; pickers run in Rust for files and for a folder), then returns at once; a background task creates the folder tree, then sends one file at a time in 8 MiB chunks of a Drive resumable session and reports each file as a `drive-upload` event (queued, running with bytes sent, done, failed with a sentence). Symlinks are skipped, a folder holds at most 5,000 files, and a failed file never stops the others. Chunks use the session URL Google returns, so a token that expires mid-upload does not matter. Resuming after a crash is not built: a failed file is picked again.
- **Quota** is `about.get?fields=storageQuota`, asked when the sidebar shows and after every upload; a plan without a limit shows the usage alone. Nothing is stored (ADR 0033 still holds).
- **Users of their own Google Cloud client** add `drive` to Data Access (docs/GOOGLE.md and the in-app guide list it) and keep `drive.readonly` listed while older accounts exist.

## Consequences

- Turning Drive on, or allowing uploads, shows Google's consent page for the broader Drive permission.
- A user who revokes Orbit at Google, or whose Google client lacks `drive`, gets "Drive permission missing" on upload and the "Allow uploads" button; reading is unaffected for `Read` accounts.
- Orbit's verification request to Google must describe uploads as the reason for `drive`.
