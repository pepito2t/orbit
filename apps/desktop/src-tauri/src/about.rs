//! Settings › About: who made Orbit, read from its public GitHub repository.

use std::time::Duration;

use serde::Deserialize;

use crate::error::CommandError;

const API: &str = "https://api.github.com";
const REPOSITORY: &str = "pepito2t/orbit";
/// One page of avatars is plenty for the About screen.
const MAX_CONTRIBUTORS: usize = 30;
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, serde::Serialize, specta::Type)]
pub struct Contributor {
    pub login: String,
    /// A `data:` URL: the window's CSP only allows local images.
    pub avatar: Option<String>,
    pub profile_url: String,
}

#[derive(Deserialize)]
struct WireContributor {
    login: String,
    avatar_url: Option<String>,
    html_url: String,
    #[serde(rename = "type")]
    kind: String,
}

/// The people who contributed to a public repository (`owner/name`), without a token. Bots and
/// AI assistants are left out: they are tools, not contributors.
async fn people(api: &str, repo: &str) -> Result<Vec<WireContributor>, reqwest::Error> {
    let mut people: Vec<WireContributor> = reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        // GitHub's API refuses requests without a User-Agent.
        .user_agent("Orbit")
        .build()?
        .get(format!("{api}/repos/{repo}/contributors"))
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    people.retain(|person| {
        let login = person.login.to_lowercase();
        person.kind != "Bot" && !login.contains("claude") && !login.contains("anthropic")
    });
    Ok(people)
}

#[tauri::command]
#[specta::specta]
pub async fn contributors() -> Result<Vec<Contributor>, CommandError> {
    let people = people(API, REPOSITORY)
        .await
        .map_err(CommandError::internal)?;
    // Spawned first, awaited in order: the avatars download side by side, the list keeps its order.
    let pending: Vec<_> = people
        .into_iter()
        .take(MAX_CONTRIBUTORS)
        .map(|person| {
            tokio::spawn(async move {
                let avatar = match &person.avatar_url {
                    Some(url) => crate::google::picture_data(&small_avatar(url)).await,
                    None => None,
                };
                Contributor {
                    login: person.login,
                    avatar,
                    profile_url: person.html_url,
                }
            })
        })
        .collect();
    let mut contributors = Vec::with_capacity(pending.len());
    for task in pending {
        contributors.push(task.await.map_err(CommandError::internal)?);
    }
    Ok(contributors)
}

fn small_avatar(url: &str) -> String {
    let separator = if url.contains('?') { '&' } else { '?' };
    format!("{url}{separator}s=64")
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use axum::routing::get;
    use axum::{Json, Router};
    use serde_json::json;

    #[tokio::test]
    async fn contributors_leave_out_bots_and_ai_assistants() {
        let person = |login: &str, kind: &str| {
            json!({ "login": login, "type": kind, "avatar_url": format!("https://avatars.example/{login}"),
                    "html_url": format!("https://github.com/{login}") })
        };
        let list = Json(json!([
            person("thomas", "User"),
            person("dependabot[bot]", "Bot"),
            person("Claude", "User"),
            person("anthropic-code-agent", "User"),
            person("camille", "User"),
        ]));
        let router = Router::new().route(
            "/repos/{owner}/{name}/contributors",
            get(move || async move { list }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let people = super::people(&api, "pepito2t/orbit").await.unwrap();
        let logins: Vec<_> = people.iter().map(|person| person.login.as_str()).collect();
        assert_eq!(logins, ["thomas", "camille"]);
        assert_eq!(people[0].html_url, "https://github.com/thomas");
    }

    #[test]
    fn asks_github_for_a_small_avatar() {
        assert_eq!(
            super::small_avatar("https://avatars.githubusercontent.com/u/1?v=4"),
            "https://avatars.githubusercontent.com/u/1?v=4&s=64"
        );
        assert_eq!(
            super::small_avatar("https://a.example/u/1"),
            "https://a.example/u/1?s=64"
        );
    }
}
