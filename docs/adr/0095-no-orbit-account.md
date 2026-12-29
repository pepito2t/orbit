# 0095 — No Orbit account

- Status: accepted
- Date: 2026-12-29
- Amends ADR 0093 and ADR 0094

## Context

Orbit asked for a GitHub sign-in before showing anything. It identified the person to the sync server, and gave Forges its first account. Both are gone (ADRs 0093 and 0094): the sign-in only filled in a name and a photo, and kept out people without a GitHub account.

## Decisions

- Orbit opens straight away. The welcome screen, the device flow, its guide, "Sign out" and the `ORBIT_GITHUB_CLIENT_ID` build variable go.
- **A local profile** replaces the account: a name and a photo, both optional, set in Settings › Profile and never sent anywhere. Without a name, Orbit shows "You".
- At launch, an account from an earlier version becomes that profile: its name (or its GitHub login) and photo stay, its id and email go, and its token is deleted from the keychain. If the keychain refuses, the next launch tries again.

## Consequences

- Orbit stays authorized on github.com until the person revokes it there.
- The iCloud form no longer suggests the account's email. It still suggests the address of an iCloud mail account already linked.
