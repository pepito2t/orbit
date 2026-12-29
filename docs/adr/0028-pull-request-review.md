# 0028 — Pull request review in Forges

- Status: superseded by [0093](0093-no-forges-no-git-client.md)
- Date: 2026-12-08

## Context

Forges showed a pull request's state and took a general comment (GitHub only), but reviewing still meant the browser. Reviewing in Orbit needs the changed files with their diffs, the inline threads, comments on a line or a range, and one review sent with a verdict. GitHub and GitLab model these differently.

## Decisions

- **Where**: `r` on a pull request in the inbox (or "Review" in its details) opens a review place in Forges (`GitPlace` `review`, keyed by the block id). It needs no local clone and stays when the open repo changes. The file list is a collapsible column in the List style of the sidebar; one file's diff shows at a time.
- **One diff viewer**: the review reuses `GitDiff`. It gained a line-number gutter, content under a line (threads, drafts, the comment box), `J` / `K` to jump between hunks, and a line range with `v` when it is not staging. Staging keys exist only when staging is possible, so other keys reach the review. A forge patch is hunks only: a synthetic `diff --git` header makes `orbit_git::parse_diff` read it, so forge and local diffs share one parser and one `DiffView`.
- **Line numbers**: every `LineView` carries both running counters (`old_line`, `new_line`), as GitLab counts them. An added line has a real new number and the next old one, and only the sides a line exists on are shown. The UI sends the line back as it got it, and `orbit-forge` maps it:
  - GitHub: `line` + `side` (`RIGHT` for added and unchanged lines, `LEFT` for removed), plus `start_line` / `start_side` for a range.
  - GitLab: `position` with the diff refs, `new_line` for added, `old_line` for removed, both for unchanged, and for a range `line_range` whose ends carry their line numbers, with `type` (`new` / `old`) on changed lines only. The optional `line_code` is left out.
- **Pinned to what was read**: the review is loaded with its diff refs (GitHub: base and head SHA; GitLab: `diff_refs`). Submitting sends them back (GitHub `commit_id`, GitLab `position` SHAs and the approval `sha`), so comments land on the lines the user saw even after a push.
- **Drafts** stay on the device (localStorage, per pull request) until the review is sent: they survive a restart and need no migration. Viewed files are local too, keyed by the head SHA, so a new push shows every file again.
- **Submit**:
  - GitHub: one `POST /pulls/{n}/reviews` with the verdict (`APPROVE`, `REQUEST_CHANGES`, `COMMENT`), the summary and every draft. It is all or nothing.
  - GitLab has no single review call in every tier: each draft becomes a diff discussion, the summary a note, then `approve`. A failure midway (network or refusal) stops there and reports how many drafts went out and whether the summary did; only those are dropped and cleared, so a retry never posts them twice (approving one's own merge request fails after the comments and summary are posted).
- **GitLab "Request changes"**: the reviewer state that blocks a merge request is not in the REST API of every tier. Orbit posts the comments and summary and withdraws the user's approval (`unapprove`, a 404 meaning there was none), and the submit form says so.
- **Threads**: GitHub resolution exists only in GraphQL. Threads are read with `reviewThreads` (paginated, `/graphql`, or `/api/graphql` beside Enterprise's `/api/v3`) and resolved with `resolveReviewThread` / `unresolveReviewThread`. A GraphQL error answered with a 200 is a failure (`FORBIDDEN` means a missing scope). Replies go through REST (`/comments/{id}/replies`). GitLab threads are diff discussions (`DiffNote`), answered with a note and resolved with `PUT ?resolved`. Outdated GitHub threads (no line any more) are listed above the diff.
- **Large pull requests**: files are read 100 per page until a short page, up to 30 pages (GitHub's 3000-file ceiling), and GitLab diffs and discussions the same way. A diff over 1500 lines stays folded until asked for, and a file without a patch (binary, too large) offers the browser.
- **Errors**: a write refused with 403 means the token can read but not write (`repo` on GitHub, `api` on GitLab, whose accounts may have been added with `read_api`). A 422 carries the forge's own reason, shown as is (approving one's own pull request, an empty body). Thread ids from the UI are checked (a number on GitHub, hex on GitLab) before they go into a URL. Comment bodies render as text, not HTML.

## Acting on pull requests and issues

Added after the review: merge, close / reopen, re-run failed CI, draft / ready. Each is a write on an explicit action only, through `forge_token::current` like the review (no retry of a write on 401), followed by a read of the item recorded without touching its inbox membership, then a sync pass: the page and the inbox change at once, and the pass moves the item out of the inbox if it left.

- **Merge readiness** is read live when an open pull request's page shows (`forge_merge_options`), and the merge sends back the head SHA it was about, so a push in between is refused by the forge rather than merged unseen.
  - GitHub: `GET /pulls/{n}` (`mergeable`, `mergeable_state`, `draft`, head and base repositories) and `GET /repos/{repo}` (`allow_merge_commit` / `allow_squash_merge` / `allow_rebase_merge`, `delete_branch_on_merge`; a missing field allows). `dirty` or `mergeable: false` is a conflict, `blocked` branch protection, `draft` a draft; `mergeable: null` / `unknown` is "still checking". `behind` (out of date) is not taken as blocked: GitHub's documentation does not say it refuses, and the merge itself answers if it does. Every reason comes with "Check again", and any action, refused or not, reads the item again. Merging is `PUT /pulls/{n}/merge` with `merge_method` and `sha`; the branch is then deleted with `DELETE /git/refs/heads/{branch}` only when head and base are the same repository, a 422 meaning the repository already deleted it. A failed deletion is reported beside a successful merge, never as a failed merge.
  - GitLab: `detailed_merge_status` (or `merge_status` on older instances) maps to one sentence per status, an unknown one shown as GitLab names it; `checking` / `unchecked` / `preparing` are "still checking". The merge method is the project's: only squashing is a choice, from `squash_option` (`always` / `never` lock it) and the request's own `squash`. `PUT /merge` sends `sha`, `squash` and `should_remove_source_branch` (default: the request's `force_remove_source_branch`, else the project's `remove_source_branch_after_merge`). A 401 there is GitLab refusing the merge to this user, as for approvals.
- **Close / reopen**: GitHub `PATCH /issues/{n}` with `state` (pull requests too); GitLab `PUT` with `state_event`.
- **Draft / ready**: GitHub only in GraphQL (`convertPullRequestToDraft` / `markPullRequestReadyForReview` on the REST `node_id`); GitLab through the title, adding `Draft: ` or stripping every `Draft:` / `[Draft]` / `(Draft)` prefix. GraphQL errors now come back as the forge's message.
- **Re-run failed CI**: GitHub re-runs the failed jobs (`POST /actions/runs/{id}/rerun-failed-jobs`) of every failed, cancelled or timed-out Actions run of the head SHA; GitLab retries the request's head pipeline (`POST /pipelines/{id}/retry`, in the pipeline's own project for a fork) when it failed or was cancelled. Zero restarted says so: CI outside Actions cannot be re-run from here.
- **Refusals**: for these actions a 403, 405, 406 or 409 keeps the forge's message (a fine-grained token without Actions write, a merge the forge blocks, a head that moved), a bare 403 still meaning a missing permission.
- **Keys**: on the item's page, `⇧M` merge (a dialog: method radios, the default first, the branch checkbox, `Enter` to confirm), `⇧D` draft / ready, `⇧B` re-run failed CI, `⇧X` close / reopen. They are palette commands scoped to the focused forge page, so the palette, the help screen and the key overrides list them.

## Limits

- Viewed state is not synced with the forge (GitHub's `markFileAsViewed`), and drafts are not GitHub pending reviews.
- GitLab threads carry no "outdated" flag: they show on the line of their latest position.
- A comment thread over 100 comments shows its first 100.
- Auto-merge (merge when the pipeline succeeds) is not offered.
- GitHub's `blocked` does not say whether failing required checks or missing approvals block the merge: the reason stays generic.
- The actions live on the item's page only, not in the inbox list nor in the review place.
- GitLab's 405 refusal is a bare "405 Method Not Allowed": the readiness line above it is the useful reason.
- Not checked against the live APIs: the payload shapes follow the GitHub and GitLab API references, and the tests run against local fakes of them.
