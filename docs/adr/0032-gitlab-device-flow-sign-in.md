# 0032 — gitlab.com accounts through the OAuth device flow

- Status: superseded by [0093](0093-no-forges-no-git-client.md)
- Date: 2026-12-09

## Context

GitHub work accounts connect in one click with the device flow; GitLab accounts needed a personal access token made by hand. GitLab offers the same OAuth 2.0 Device Authorization Grant (RFC 8628), but its access tokens expire after two hours and come with a refresh token that rotates on every use.

## Decisions

- **Only gitlab.com** uses the device flow, with Orbit's own non-confidential application (its ID read at compile time from `ORBIT_GITLAB_CLIENT_ID`, no secret in the app). Self-managed instances, and builds without the ID, keep the personal access token form.
- **Scope `api`**: comments, review replies, resolving threads and submitting reviews write through the API, and `read_api` cannot. GitLab has no narrower write scope for user-owned applications; the UI says so in one line.
- **One keychain entry per account**: a personal access token stays a plain string; an OAuth account stores its access token, refresh token, expiry and client ID as one JSON value under the same key. One write saves a rotated pair atomically, and no database change is needed.
- **One place reads the token** (`forge_token::current`), for sync and for actions. It refreshes when the token expires within five minutes, and a sync pass refused with 401 refreshes once and retries once. Refreshes take turns behind one lock and re-read the keychain first, so two callers never spend the same refresh token.
- **Revoked**: when GitLab refuses the refresh token, Orbit forgets it, and the account shows "Sign-in expired" with a one-click "Reconnect" (the device flow again) without asking GitLab again. A pair that came without a refresh token ends the same way at expiry. A 429, a 5xx or a network failure keeps the pair for the next pass.
- **Headers**: OAuth tokens go in `Authorization: Bearer`; personal access tokens keep `PRIVATE-TOKEN`.

## Consequences

- Actions refresh an expiring token but don't retry on a 401: a review that was partly sent would be sent twice.
- A sign-in made with one build's application can only be refreshed by that application (its client ID is stored with the pair).
