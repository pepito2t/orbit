//! GitLab REST API v4 (gitlab.com, or a self-hosted instance).

use serde::Deserialize;

use crate::{
    check, http, optional_ci, parse_time, CiState, ForgeError, ForgeItem, ForgeUser, Involvement,
    ItemKind,
};

const CI_LOOKUPS: usize = 20;

/// No `Debug`: holds the token.
pub struct GitLab {
    api: String,
    token: String,
    http: reqwest::Client,
}

#[derive(Deserialize)]
struct WireUser {
    id: i64,
    username: String,
    name: Option<String>,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct WireAuthor {
    username: String,
}

#[derive(Deserialize)]
struct WireItem {
    iid: i64,
    project_id: i64,
    title: String,
    state: String,
    web_url: String,
    updated_at: String,
    author: Option<WireAuthor>,
    #[serde(default)]
    labels: Vec<String>,
    #[serde(default)]
    draft: bool,
}

#[derive(Deserialize)]
struct WirePipeline {
    status: String,
}

#[derive(Deserialize)]
struct WireMergeRequest {
    head_pipeline: Option<WirePipeline>,
}

/// A project path as one URL segment (`group/app` → `group%2Fapp`).
fn project_segment(repo: &str) -> String {
    repo.replace('/', "%2F")
}

#[derive(Deserialize)]
struct WireToken {
    #[serde(default)]
    scopes: Vec<String>,
}

/// `https://gitlab.com/group/project/-/merge_requests/5` → `group/project`.
fn repo_of(web_url: &str) -> String {
    let path = web_url.split("://").nth(1).unwrap_or(web_url);
    let path = path.split_once('/').map_or("", |(_, rest)| rest);
    path.split("/-/").next().unwrap_or(path).to_owned()
}

impl GitLab {
    /// `api`: `https://gitlab.com/api/v4`, or the same path on a self-hosted instance.
    pub fn new(api: &str, token: &str) -> Result<Self, ForgeError> {
        Ok(GitLab {
            api: crate::checked_base(api)?,
            token: token.to_owned(),
            http: http()?,
        })
    }

    pub fn host(&self) -> String {
        let without_scheme = self.api.split("://").nth(1).unwrap_or(&self.api);
        without_scheme
            .split('/')
            .next()
            .unwrap_or(without_scheme)
            .to_owned()
    }

    fn get(&self, path: &str) -> reqwest::RequestBuilder {
        self.http
            .get(format!("{}{path}", self.api))
            .header("PRIVATE-TOKEN", &self.token)
    }

    /// Who the token belongs to; it must at least read the API.
    pub async fn user(&self) -> Result<ForgeUser, ForgeError> {
        let user: WireUser = check(self.get("/user").send().await?)
            .await?
            .json()
            .await
            .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        // Older instances lack this endpoint: then the token is taken as it is.
        if let Ok(response) = check(self.get("/personal_access_tokens/self").send().await?).await {
            if let Ok(token) = response.json::<WireToken>().await {
                if !token
                    .scopes
                    .iter()
                    .any(|scope| scope == "api" || scope == "read_api")
                {
                    return Err(ForgeError::MissingScopes("read_api".into()));
                }
            }
        }
        Ok(ForgeUser {
            id: user.id,
            login: user.username,
            name: user.name,
            avatar_url: user.avatar_url,
        })
    }

    async fn list(&self, path: &str) -> Result<Vec<WireItem>, ForgeError> {
        check(self.get(path).query(&[("per_page", "50")]).send().await?)
            .await?
            .json()
            .await
            .map_err(|error| ForgeError::Protocol(error.to_string()))
    }

    /// Open merge requests and issues involving `login`, each once, with pipeline states.
    pub async fn inbox(&self, login: &str) -> Result<Vec<ForgeItem>, ForgeError> {
        let lists = [
            (
                format!("/merge_requests?state=opened&scope=all&reviewer_username={login}"),
                ItemKind::PullRequest,
                Involvement::ReviewRequested,
            ),
            (
                "/merge_requests?state=opened&scope=assigned_to_me".to_owned(),
                ItemKind::PullRequest,
                Involvement::Assigned,
            ),
            (
                "/merge_requests?state=opened&scope=created_by_me".to_owned(),
                ItemKind::PullRequest,
                Involvement::Authored,
            ),
            (
                "/issues?state=opened&scope=assigned_to_me".to_owned(),
                ItemKind::Issue,
                Involvement::Assigned,
            ),
            (
                "/issues?state=opened&scope=created_by_me".to_owned(),
                ItemKind::Issue,
                Involvement::Authored,
            ),
        ];
        let mut items: Vec<(ForgeItem, i64)> = Vec::new();
        for (path, kind, involvement) in lists {
            for wire in self.list(&path).await? {
                if items.iter().any(|(known, _)| known.url == wire.web_url) {
                    continue;
                }
                let state = match (wire.draft, wire.state.as_str()) {
                    (true, _) => "draft".to_owned(),
                    (_, "opened") => "open".to_owned(),
                    (_, other) => other.to_owned(),
                };
                items.push((
                    ForgeItem {
                        kind,
                        repo: repo_of(&wire.web_url),
                        number: wire.iid,
                        title: wire.title,
                        state,
                        url: wire.web_url,
                        author: wire
                            .author
                            .map(|author| author.username)
                            .unwrap_or_default(),
                        updated_at: parse_time(&wire.updated_at)?,
                        involvement,
                        ci: None,
                        labels: wire.labels,
                    },
                    wire.project_id,
                ));
            }
        }
        items.sort_by_key(|(item, _)| std::cmp::Reverse(item.updated_at));
        for (item, project) in items
            .iter_mut()
            .filter(|(item, _)| item.kind == ItemKind::PullRequest)
            .take(CI_LOOKUPS)
        {
            item.ci = optional_ci(self.pipeline(*project, item.number).await)?;
        }
        Ok(items.into_iter().map(|(item, _)| item).collect())
    }

    async fn pipeline(&self, project: i64, iid: i64) -> Result<Option<CiState>, ForgeError> {
        let detail: WireMergeRequest = check(
            self.get(&format!("/projects/{project}/merge_requests/{iid}"))
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        Ok(detail
            .head_pipeline
            .map(|pipeline| match pipeline.status.as_str() {
                "success" => CiState::Success,
                "failed" | "canceled" => CiState::Failure,
                _ => CiState::Pending,
            }))
    }
}

impl GitLab {
    /// One item as it is now (a mentioned item that left the inbox: merged, closed…).
    pub async fn refresh(
        &self,
        kind: ItemKind,
        repo: &str,
        number: i64,
    ) -> Result<ForgeItem, ForgeError> {
        let collection = match kind {
            ItemKind::PullRequest => "merge_requests",
            ItemKind::Issue => "issues",
        };
        let detail: serde_json::Value = check(
            self.get(&format!(
                "/projects/{}/{collection}/{number}",
                project_segment(repo)
            ))
            .send()
            .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| ForgeError::Protocol(error.to_string()))?;
        let text = |name: &str| {
            detail
                .get(name)
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        let state = match (
            detail.get("draft").and_then(serde_json::Value::as_bool),
            text("state").as_str(),
        ) {
            (Some(true), "opened") => "draft".to_owned(),
            (_, "opened") => "open".to_owned(),
            (_, other) => other.to_owned(),
        };
        let ci = detail
            .get("head_pipeline")
            .and_then(|pipeline| pipeline.get("status"))
            .and_then(serde_json::Value::as_str)
            .map(|status| match status {
                "success" => CiState::Success,
                "failed" | "canceled" => CiState::Failure,
                _ => CiState::Pending,
            });
        Ok(ForgeItem {
            kind,
            repo: repo.to_owned(),
            number,
            title: text("title"),
            state,
            url: text("web_url"),
            author: detail
                .get("author")
                .and_then(|author| author.get("username"))
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            updated_at: parse_time(&text("updated_at"))?,
            involvement: Involvement::Mentioned,
            ci,
            labels: detail
                .get("labels")
                .and_then(serde_json::Value::as_array)
                .map(|labels| {
                    labels
                        .iter()
                        .filter_map(|label| label.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repo_comes_from_the_web_address() {
        assert_eq!(
            repo_of("https://gitlab.com/team/sub/app/-/merge_requests/5"),
            "team/sub/app"
        );
        assert_eq!(
            repo_of("https://git.example.ch/ops/infra/-/issues/9"),
            "ops/infra"
        );
    }
}
