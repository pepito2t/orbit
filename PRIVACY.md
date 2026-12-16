# Privacy policy

Orbit is a desktop app that keeps your data on your computer. Its developers run no server that receives your data, and Orbit contains no analytics, tracking or advertising.

## Google account data

When you connect a Google account, Orbit asks for:

- **Gmail** (`https://mail.google.com/`): to read, send, archive and label your mail over IMAP and SMTP.
- **Google Calendar** (`https://www.googleapis.com/auth/calendar`): to show your events, create and change them, and answer invitations.
- **Your email address and basic profile** (`openid`, `email`, `profile`): to show which account is connected.

Only if you turn Drive on for an account (Settings › Apps › Google Drive):

- **Google Drive** (`https://www.googleapis.com/auth/drive`): to list your recent and starred files and your folders, search them by name or content, show a preview (the text of a Doc, Slides or text file, the first sheet of a Sheet as a table, or the thumbnail Google makes), show how much of your storage is used, and upload the files and folders you choose. Google's permission covers editing and deleting too, but Orbit only ever creates the files and folders you pick: it never changes, moves, shares or deletes an existing file. Accounts that turned Drive on before uploads existed keep the older read-only permission (`https://www.googleapis.com/auth/drive.readonly`) until you choose to allow uploads.

Orbit talks to Google directly from your computer. Your mail and events are stored on your computer only, and the sign-in tokens in your operating system's keychain. Drive files are not stored: each list and preview is asked from Google when you open it and stays in the window. The one exception is the text of a file you hand to the AI agent with `@`, which stays in that conversation, on this computer only. Nothing is sent to Orbit's developers or to anyone else. Orbit's multi-device sync never includes mail or Drive files.

Orbit's use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

## Microsoft account data

When you connect an Outlook.com or Microsoft 365 account, Orbit asks for:

- **Mail** (`IMAP.AccessAsUser.All`, `SMTP.Send`, `Mail.Send`): to read, send and file your mail. `Mail.Send` is used when your mailbox does not accept SMTP.
- **Calendar** (`Calendars.ReadWrite`): to show your events, create and change them, and answer invitations.
- **Your email address and basic profile** (`openid`, `email`, `profile`), and lasting access (`offline_access`): to show which account is connected and stay signed in.

Orbit talks to Microsoft directly from your computer, under the same rules: mail and events are stored on your computer only, and the sign-in tokens in your operating system's keychain.

## What leaves your computer

Always:

- **Update check**: shortly after launch, Orbit downloads the latest release's version file from GitHub.
- **Orbit account**: you sign in with GitHub, which shares your public profile and email address with Orbit.

When you use it:

- **Sync**: your docs, tasks and tags go to the sync server you choose, signed in with your GitHub account. Mail stays on each device. Sync is **not end-to-end encrypted**: the connection to the server is encrypted (HTTPS), but the server stores your docs, notes, tasks and tags as readable data, so whoever runs it (or gets into it) can read them. Use a server you run or trust, or leave sync off.
- **AI agent**: what you send to the agent, including the mail or events it reads for you once you allow it, goes to the AI provider you pick (or stays on your computer with a local model). A Drive file goes there only when you reference it with `@` in a message: its text is read from Google when you send that message.
- **GitHub and GitLab**: Orbit reads your pull requests and issues with the account you link.
- **Telegram**: when you sign in, Orbit talks to Telegram's servers directly from your computer, as your account: it reads your chats and their recent messages, sends what you write and the files you pick or drop on a chat, and marks chats read. Messages stay in memory and are never indexed, synced or sent to the AI agent; a notification's text is kept in Orbit's local database. The sign-in is kept in your operating system's keychain; signing out deletes it.
- **WhatsApp**: when you link it, Orbit connects to WhatsApp's servers from your computer as a linked device of your phone, with an unofficial client: it receives your new messages and the recent history your phone sends once, sends what you write and the files you pick or drop on a chat, marks chats read, shows you online while a chat is open on screen, and asks for chats' profile photos. Messages stay in memory and are never indexed, synced or sent to the AI agent; a notification's text is kept in Orbit's local database. The chat list (names, unread counts, no messages), the names from your phone's address book that WhatsApp shares with linked devices, and the device's encryption keys are kept in Orbit's data folder; signing out unlinks the device and deletes them. WhatsApp may restrict or ban accounts that use unofficial clients.
- **Pictures you send** on Telegram or WhatsApp leave without their metadata, the same way on macOS, Windows and Linux; the file on your computer is not changed, and the image itself is not re-encoded.
  - JPEG and PNG (as photos or as files): location (GPS), dates, camera and lens, owner, XMP and IPTC data, comments, embedded thumbnails and anything after the image's end are removed from the copy that is sent. Only the colour profile and the orientation stay.
  - HEIC (and AVIF) pictures, sent as files: their Exif and XMP blocks (location, dates, camera, owner) are overwritten with zeros in the copy that is sent. Everything else stays, including the orientation, the colour profile and any depth map or thumbnail image.
  - WebP pictures, sent as files: their EXIF and XMP chunks, and anything after the image's end, are removed from the copy that is sent.
  - A picture Orbit can't read safely is refused rather than sent with its metadata.
  - **Videos and TIFF pictures (camera raw files included) are sent as they are, with their location and camera details**: the preview marks each of them before you send. Other files are sent as they are too.
- **Mail setup**: for an address whose provider Orbit doesn't know, Orbit asks Thunderbird's provider database (`autoconfig.thunderbird.net`) for its servers. Only the domain name is sent.
- **Senders' photos in Mail**: for each sender shown in Mail, Orbit asks Gravatar (`gravatar.com`) for a photo, sending a SHA-256 hash of the sender's address, never the address itself or the mail. Answers are kept in Orbit's cache folder for a week. Turn it off in Settings › Apps › Mail ("Show senders' photos (Gravatar)") and nothing is asked.
- **About**: Settings › About lists the project's contributors from GitHub.

## Removing your data

Disconnect an account in Settings › Apps to delete its tokens and local data. Turning Drive off stops Orbit from reading Drive at once; Google keeps the permission until you reconnect the account without it or revoke Orbit's access. You can revoke Orbit's access at any time at <https://myaccount.google.com/permissions> for Google, <https://account.live.com/consent/Manage> for a personal Microsoft account and <https://myapps.microsoft.com> for a work one. Uninstalling Orbit and deleting its data folder removes everything.

## Contact

Open an issue at <https://github.com/pepito2t/orbit/issues>.
