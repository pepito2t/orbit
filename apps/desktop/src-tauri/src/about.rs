//! Settings › About: who made Orbit, read from its public GitHub repository.

use crate::error::CommandError;

const API: &str = "https://api.github.com";
const REPOSITORY: &str = "pepito2t/orbit";
/// One page of avatars is plenty for the About screen.
const MAX_CONTRIBUTORS: usize = 30;

#[derive(Debug, serde::Serialize, specta::Type)]
pub struct Contributor {
    pub login: String,
    /// A `data:` URL: the window's CSP only allows local images.
    pub avatar: Option<String>,
    pub profile_url: String,
}

#[tauri::command]
#[specta::specta]
pub async fn contributors() -> Result<Vec<Contributor>, CommandError> {
    let people = orbit_forge::contributors(API, REPOSITORY)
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
                    profile_url: person.profile_url,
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
