# Orbit's Google client (maintainer, once)

Release builds of Orbit sign in to Google with Orbit's own OAuth client, so users only click "Sign in with Google". This page sets that client up: about 5 minutes, once. Builds without it (development, forks) fall back to "Advanced: use your own Google Cloud client" in Settings › Apps.

## 1. The Google Cloud project

1. Open <https://console.cloud.google.com/projectcreate>, name it `Orbit`, create it.
2. APIs & Services › Library: enable **Google Calendar API** (<https://console.cloud.google.com/apis/library/calendar-json.googleapis.com>) and **Google Drive API** (<https://console.cloud.google.com/apis/library/drive.googleapis.com>). Gmail goes through IMAP/SMTP and needs no API.

## 2. The consent screen

1. Google Auth Platform › Get started (<https://console.cloud.google.com/auth/overview>): app name `Orbit`, a support email, audience **External**, a contact email.
2. Branding: home page `https://orbit.tmbk.ch`, privacy policy `https://orbit.tmbk.ch/privacy/`, authorized domain `tmbk.ch`. Google requires domain ownership: verify the Domain property `tmbk.ch` in Google Search Console with a DNS TXT record. No logo: a logo requires Google's brand verification before the app can be published.
3. Data Access › Add or remove scopes: tick `userinfo.email`, `userinfo.profile` and `openid` (Orbit shows which account is connected), then under "Manually add scopes" add:
   - `https://mail.google.com/`
   - `https://www.googleapis.com/auth/calendar`
   - `https://www.googleapis.com/auth/drive` (asked only from users who turn Drive on; it replaces `drive.readonly` so Orbit can upload, see ADR 0055. Keep `drive.readonly` listed too while accounts turned on before uploads still use it)

## 3. The client

Clients › Create client (<https://console.cloud.google.com/auth/clients/create>), type **Desktop app**, name `Orbit`. Keep the client ID and the client secret. Orbit uses PKCE and a `127.0.0.1` loopback redirect: no redirect URI to declare.

## 4. Publish

Audience › **Publish app** (status "In production"). In "Testing", Google cuts every sign-in after 7 days.

Until Google verifies the app, users see **"Google hasn't verified this app"** and must click Advanced › Go to Orbit, and the app is capped at **100 users**. `https://mail.google.com/` and `https://www.googleapis.com/auth/drive` are restricted scopes: lifting the warning and the cap needs Google's verification (and a security assessment). Start it from Verification Center when needed.

## 5. The repository secrets

```bash
gh secret set ORBIT_GOOGLE_CLIENT_ID -R pepito2t/orbit
gh secret set ORBIT_GOOGLE_CLIENT_SECRET -R pepito2t/orbit
```

Each command prompts for the value. `.github/workflows/release.yml` passes them to the build step only (never to CI on pull requests), and `option_env!` compiles them into the app. Required: the release stops before building when either is empty. Google considers a desktop client's secret public; it is not a credential for user data.

Check: a release build shows "Sign in with Google" with the Advanced section closed. For a local build with the client, put `ORBIT_GOOGLE_CLIENT_ID=…` and `ORBIT_GOOGLE_CLIENT_SECRET=…` in `.env` at the repository root (see `docs/RELEASING.md`).
