//! What it takes to merge, close, re-run or un-draft a pull / merge request: the forge's
//! answers mapped to one shape, away from I/O.

use serde::{Deserialize, Serialize};

use crate::ForgeError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeMethod {
    Merge,
    Squash,
    Rebase,
}

/// Whether the forge would merge it now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Readiness {
    Ready,
    /// The forge is still computing it (GitHub `mergeable: null`, GitLab `checking`).
    Checking,
    /// Why not, in one English sentence.
    Blocked(String),
    /// Why the forge may refuse it, in one English sentence: some users (admins) may merge
    /// anyway, so the forge's own answer decides.
    MayRefuse(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergeOptions {
    /// The methods the repository allows, its default first.
    pub methods: Vec<MergeMethod>,
    /// The head commit the readiness is about; a merge sends it back.
    pub head: String,
    /// `None`: the branch cannot be deleted from here (a fork's, on GitHub). Otherwise the
    /// repository's or the request's default.
    pub delete_branch: Option<bool>,
    pub readiness: Readiness,
}

/// A merge went through; deleting the branch, a second call on GitHub, may not have.
#[derive(Debug)]
pub struct Merged {
    pub branch_error: Option<ForgeError>,
}

/// The allowed methods, the default first (merge, squash, rebase when nothing says).
pub(crate) fn github_methods(merge: bool, squash: bool, rebase: bool) -> Vec<MergeMethod> {
    let allowed: Vec<MergeMethod> = [
        (merge, MergeMethod::Merge),
        (squash, MergeMethod::Squash),
        (rebase, MergeMethod::Rebase),
    ]
    .into_iter()
    .filter_map(|(allowed, method)| allowed.then_some(method))
    .collect();
    if allowed.is_empty() {
        vec![MergeMethod::Merge]
    } else {
        allowed
    }
}

/// GitHub's `mergeable` and `mergeable_state` (the REST names of `mergeStateStatus`).
pub(crate) fn github_readiness(draft: bool, mergeable: Option<bool>, state: &str) -> Readiness {
    let blocked = |reason: &str| Readiness::Blocked(reason.to_owned());
    match (draft, mergeable, state) {
        (true, _, _) | (_, _, "draft") => blocked("Draft: mark it ready for review first."),
        (_, _, "dirty") | (_, Some(false), _) => blocked("Conflicts with the base branch."),
        (_, _, "blocked") => Readiness::MayRefuse(
            "Branch protection may require reviews or checks first.".to_owned(),
        ),
        (_, None, _) | (_, _, "unknown") => Readiness::Checking,
        _ => Readiness::Ready,
    }
}

/// GitLab's squash setting: whether squashing is offered, and which comes first.
pub(crate) fn gitlab_methods(squash_option: &str, squash_chosen: Option<bool>) -> Vec<MergeMethod> {
    let (merge, squash) = (MergeMethod::Merge, MergeMethod::Squash);
    match (squash_option, squash_chosen) {
        ("always", _) => vec![squash],
        ("never", _) => vec![merge],
        (_, Some(true)) => vec![squash, merge],
        (_, Some(false)) => vec![merge, squash],
        ("default_on", None) => vec![squash, merge],
        _ => vec![merge, squash],
    }
}

/// GitLab's `detailed_merge_status`, or the older `merge_status` on instances without it.
pub(crate) fn gitlab_readiness(detailed: Option<&str>, legacy: Option<&str>) -> Readiness {
    let blocked = |reason: &str| Readiness::Blocked(reason.to_owned());
    let Some(status) = detailed else {
        return match legacy {
            Some("can_be_merged") => Readiness::Ready,
            Some("cannot_be_merged" | "cannot_be_merged_recheck") => {
                blocked("Conflicts with the target branch.")
            }
            _ => Readiness::Checking,
        };
    };
    match status {
        "mergeable" => Readiness::Ready,
        "checking" | "unchecked" | "preparing" | "approvals_syncing" => Readiness::Checking,
        "ci_must_pass" => blocked("The pipeline must pass first."),
        "ci_still_running" => blocked("The pipeline is still running."),
        "conflict" | "broken_status" => blocked("Conflicts with the target branch."),
        "draft_status" => blocked("Draft: mark it ready for review first."),
        "not_approved" => blocked("Missing approvals."),
        "requested_changes" => blocked("A reviewer requested changes."),
        "discussions_not_resolved" => blocked("Open threads must be resolved first."),
        "need_rebase" => blocked("The branch needs a rebase on its target."),
        "blocked_status" | "merge_request_blocked" => blocked("Blocked by another merge request."),
        "not_open" => blocked("The merge request is not open."),
        "status_checks_must_pass" | "external_status_checks" => {
            blocked("External status checks must pass first.")
        }
        "commits_status" => blocked("The source branch is missing or has no commits."),
        other => Readiness::Blocked(format!("GitLab: {}", other.replace('_', " "))),
    }
}

/// GitLab reads a merge request as a draft from its title.
pub(crate) fn draft_title(title: &str, draft: bool) -> String {
    let mut ready = title.trim_start();
    while let Some(rest) = strip_draft_prefix(ready) {
        ready = rest.trim_start();
    }
    if draft {
        format!("Draft: {ready}")
    } else {
        ready.to_owned()
    }
}

fn strip_draft_prefix(title: &str) -> Option<&str> {
    ["draft:", "[draft]", "(draft)"].iter().find_map(|prefix| {
        title
            .get(..prefix.len())
            .filter(|head| head.eq_ignore_ascii_case(prefix))
            .map(|_| &title[prefix.len()..])
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_offers_what_the_repository_allows_merge_first() {
        use MergeMethod::*;
        assert_eq!(github_methods(true, true, true), [Merge, Squash, Rebase]);
        assert_eq!(github_methods(false, true, true), [Squash, Rebase]);
        assert_eq!(github_methods(false, false, false), [Merge]);
    }

    #[test]
    fn github_readiness_says_why_not() {
        assert_eq!(
            github_readiness(false, Some(true), "clean"),
            Readiness::Ready
        );
        assert_eq!(
            github_readiness(false, Some(true), "unstable"),
            Readiness::Ready
        );
        // Only out of date: GitHub says if its protection refuses it.
        assert_eq!(
            github_readiness(false, Some(true), "behind"),
            Readiness::Ready
        );
        assert_eq!(
            github_readiness(false, None, "unknown"),
            Readiness::Checking
        );
        // An admin may bypass branch protection: GitHub says if it refuses.
        assert!(matches!(
            github_readiness(false, Some(true), "blocked"),
            Readiness::MayRefuse(reason) if reason.contains("Branch protection")
        ));
        for (draft, mergeable, state, reason) in [
            (true, Some(true), "draft", "Draft"),
            (false, Some(false), "dirty", "Conflicts"),
        ] {
            assert!(
                matches!(github_readiness(draft, mergeable, state), Readiness::Blocked(text) if text.contains(reason)),
                "{state}"
            );
        }
    }

    #[test]
    fn gitlab_squash_follows_the_project_then_the_request() {
        use MergeMethod::*;
        assert_eq!(gitlab_methods("always", Some(false)), [Squash]);
        assert_eq!(gitlab_methods("never", Some(true)), [Merge]);
        assert_eq!(gitlab_methods("default_on", None), [Squash, Merge]);
        assert_eq!(gitlab_methods("default_off", Some(true)), [Squash, Merge]);
        assert_eq!(gitlab_methods("", None), [Merge, Squash]);
    }

    #[test]
    fn gitlab_readiness_reads_the_detailed_status() {
        assert_eq!(gitlab_readiness(Some("mergeable"), None), Readiness::Ready);
        assert_eq!(
            gitlab_readiness(Some("checking"), None),
            Readiness::Checking
        );
        assert_eq!(
            gitlab_readiness(Some("ci_must_pass"), None),
            Readiness::Blocked("The pipeline must pass first.".into())
        );
        assert_eq!(
            gitlab_readiness(Some("security_policy_violations"), None),
            Readiness::Blocked("GitLab: security policy violations".into())
        );
        assert_eq!(
            gitlab_readiness(None, Some("can_be_merged")),
            Readiness::Ready
        );
        assert!(matches!(
            gitlab_readiness(None, Some("cannot_be_merged")),
            Readiness::Blocked(_)
        ));
    }

    #[test]
    fn draft_titles_gain_or_lose_every_prefix() {
        assert_eq!(draft_title("Fix sync", true), "Draft: Fix sync");
        assert_eq!(draft_title("Draft: Fix sync", true), "Draft: Fix sync");
        assert_eq!(
            draft_title("[Draft] (draft) DRAFT: Fix sync", false),
            "Fix sync"
        );
        assert_eq!(draft_title("Drafting the plan", false), "Drafting the plan");
    }
}
