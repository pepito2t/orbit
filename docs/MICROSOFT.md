# Orbit's Microsoft application (maintainer, once)

Release builds of Orbit sign in to Outlook.com and Microsoft 365 with Orbit's own application, so users only click "+ Outlook". This page registers it: about 10 minutes, once. Builds without it show Outlook as "Soon", unless the user sets their own application under Settings › Apps › Mail › "Advanced: use your own Microsoft application" (the same steps 1 to 3 apply).

There is no client secret anywhere: Orbit is a public client and uses PKCE.

## 1. Register the application

You need an Azure account with a directory (free: <https://azure.microsoft.com/pricing/purchase-options/azure-account>). Use a **work or school account of a directory you administer**, not a bare personal account: an application registered with a personal Microsoft account can never be publisher verified (step 5).

1. Open <https://entra.microsoft.com> and sign in.
2. **Entra ID** › **App registrations** › **New registration**.
3. **Name**: `Orbit` (users see it on the consent page).
4. **Supported account types**: **Any Entra ID Tenant + Personal Microsoft accounts**. The other choices refuse either outlook.com addresses or other companies.
5. **Redirect URI**: leave empty, then **Register**.
6. On **Overview**, copy the **Application (client) ID** (a GUID).

## 2. The redirect

**Authentication** › **Add a platform** (or **Add redirect URI**) › **Mobile and desktop applications** › under custom redirect URIs, type exactly:

```
http://localhost
```

then **Configure**. No port, no path, no `https`, not `127.0.0.1`: Microsoft ignores the port for `localhost` only, and Orbit picks a free one at each sign-in. Do not choose the "Web" or "Single-page application" platform: both break the sign-in of a desktop app. Leave the implicit grant boxes unticked.

## 3. The permissions

**API permissions** › **Add a permission**, always **Delegated permissions** (never "Application permissions"):

1. **Microsoft Graph** › **Delegated permissions**: tick `openid`, `email`, `profile`, `offline_access`, `Calendars.ReadWrite`, `Mail.Send`, `IMAP.AccessAsUser.All` and `SMTP.Send`, then **Add permissions**.
2. `User.Read`, added by default, is not used: remove it (`···` › **Remove permission**).

The portal lists the IMAP and SMTP permissions under Microsoft Graph; Orbit asks for them by their Outlook names (`https://outlook.office.com/IMAP.AccessAsUser.All`, `https://outlook.office.com/SMTP.Send`), as Microsoft's IMAP guide says. Users grant everything on one page at sign-in.

## 4. The consent page

**Branding & properties**: home page `https://orbit.tmbk.ch`, privacy statement `https://orbit.tmbk.ch/privacy/`. Under **Publisher domain**, set and verify `tmbk.ch`: Microsoft asks for a JSON file served at `https://tmbk.ch/.well-known/microsoft-identity-association.json`.

## 5. Work accounts and publisher verification

- **Personal accounts** (outlook.com, hotmail, live) can sign in as soon as steps 1 to 3 are done.
- **Work and school accounts**: an unverified application from another company is refused to ordinary users, who see "Need admin approval". Verification is free but needs a verified Microsoft AI Cloud Partner Program account: **Branding & properties** › **Publisher verification** (<https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview>).
- Even verified, Microsoft's default consent policy leaves mail and calendar permissions to administrators: many companies must approve Orbit once for everyone. Their administrator opens `https://login.microsoftonline.com/organizations/adminconsent?client_id=<client ID>` or grants it when signing in.

## 6. The repository secret

```bash
gh secret set ORBIT_MICROSOFT_CLIENT_ID -R pepito2t/orbit   # paste the Application (client) ID
```

`.github/workflows/release.yml` passes it to the build step and `option_env!` compiles it into the app. Optional: without it the release still builds, with a warning, and Outlook stays "Soon". The ID is not confidential (it is in the address of the sign-in page); a secret only keeps it with the other clients. For a local build, set `ORBIT_MICROSOFT_CLIENT_ID` as described under "Dev with Orbit's clients" in `docs/RELEASING.md`.

## 7. Check with real accounts

Tests only use local fakes. Before announcing Outlook, try a release build with an outlook.com account and a work account:

1. On outlook.com, turn on **Settings › Mail › Forwarding and IMAP › Let devices and apps use IMAP** (off by default). Before that, Orbit must say so in Settings › Apps › Mail.
2. Sign in: mail, folders and calendars appear. Restart Orbit, wait more than an hour: both still sync (the refresh token rotates).
3. Send a message: it appears once in Sent, and a reply joins its conversation.
4. Work account with Authenticated SMTP turned off: a message still goes (through Microsoft Graph); one with a Bcc says why it can't.
5. Create, move and delete an event, a weekly event and an all-day one; add a Teams call (work account); answer an invitation from the mail and from the calendar.
