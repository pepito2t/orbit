# Privacy policy

Orbit is a desktop app that keeps your data on your computer. Its developers run no server that receives your data, and Orbit contains no analytics, tracking or advertising.

## Google account data

When you connect a Google account, Orbit asks for:

- **Gmail** (`https://mail.google.com/`): to read, send, archive and label your mail over IMAP and SMTP.
- **Google Calendar** (`https://www.googleapis.com/auth/calendar`): to show your events, create and change them, and answer invitations.
- **Your email address and basic profile** (`openid`, `email`, `profile`): to show which account is connected.

Orbit talks to Google directly from your computer. Your mail and events are stored on your computer only, and the sign-in tokens in your operating system's keychain. Nothing is sent to Orbit's developers or to anyone else. Orbit's multi-device sync never includes mail.

Orbit's use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

## What leaves your computer

Always:

- **Update check**: shortly after launch, Orbit downloads the latest release's version file from GitHub.
- **Orbit account**: you sign in with GitHub, which shares your public profile and email address with Orbit.

When you use it:

- **Sync**: your docs, tasks and tags go to the sync server you choose, signed in with your GitHub account. Mail stays on each device.
- **AI agent**: what you send to the agent, including any mail or event you ask it to read, goes to the AI provider you pick (or stays on your computer with a local model).
- **GitHub and GitLab**: Orbit reads your pull requests and issues with the account you link.
- **Mail setup**: for an address whose provider Orbit doesn't know, Orbit asks Thunderbird's provider database (`autoconfig.thunderbird.net`) for its servers. Only the domain name is sent.
- **Web apps**: adding one downloads the site's page and icon; the site then runs in Orbit as in a browser.
- **About**: Settings › About lists the project's contributors from GitHub.

## Removing your data

Disconnect an account in Settings › Apps to delete its tokens and local data. You can also revoke Orbit's access at <https://myaccount.google.com/permissions>. Uninstalling Orbit and deleting its data folder removes everything.

## Contact

Open an issue at <https://github.com/pepito2t/orbit/issues>.
