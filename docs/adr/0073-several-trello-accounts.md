# 0073. Several Trello accounts

Date: 2026-12-14 · Status: accepted

## Context

Trello was one account: one token under `trello:token` in the keychain, every command using it. People with a personal and a work Trello member had to sign out and in to switch.

## Decision

- An account is a Trello member, identified by its member id. The keychain holds the list of accounts (`trello:accounts`, JSON: id, name, username, avatar URL) and one token per account under `trello:token:<member id>`. Connecting the same member again replaces its token instead of adding a second entry; that is also how a revoked account is reconnected.
- Migration: an older `trello:token` is used at once as an account with an empty id, so nothing stops working. The first answer from Trello (`/members/me`) gives its member id; the token then moves to `trello:token:<id>`, joins the list and the old key is deleted. Offline, it stays as it is and is retried next launch.
- Boards carry their account: `KanbanBoard.account` (filled by the app; the source leaves it `None`). Every Trello command takes the account id, and the board cache is keyed by account and board, so the same board seen by two accounts is two entries.
- A 401 marks only that account revoked (in memory; Trello is asked again once per launch). Its boards are left out, Settings shows "Reconnect" on its row, and the other accounts keep working. Other failures (offline, rate limit) still fail the command.
- New tokens are asked for 30 days (`expiration=30days`); an expired one answers 401 like a revoked one, so its account shows "Reconnect". Tokens saved by earlier versions (`expiration=never`) keep working until Trello refuses them.
- The sign-in relay page never puts the token in a URL: it reads it from the `#token=` fragment, wipes the fragment with `history.replaceState`, and POSTs it to `127.0.0.1:47613/token` with the sign-in's random `state`. The local server takes the token only from that POST with the right `state`; a token in a query is ignored.
- `trello.defaultList` in settings.json gains `account`. A default list saved before has none: the app finds its account from the board id, the agent tries the accounts in order.
- The agent's and MCP clients' tools see every account: `list_boards` covers them all and names each board's account (Trello username). Reads and writes, which take a board, list or card id, go through the first account Trello lets see the item, the default list's account first.
- Lists group by account first (only with two accounts or more), then by workspace as before.

## Consequences

- No reconnect after the update; the old key disappears at the first launch online.
- The account list is metadata kept beside the tokens in the keychain rather than in the database, so no migration and no sync of Trello accounts across devices (tokens are per device anyway).
- A card or list id reached through the agent with two accounts that both see it uses the first one; both can, so the edit lands the same way.
