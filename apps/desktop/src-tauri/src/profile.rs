//! The name and photo Orbit shows for the person using this device. Nothing to sign in to.

use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::error::CommandError;
use crate::mail::MailSecrets;

const PROFILE_SETTING: &str = "orbit_user";
/// The GitHub token versions with a sign-in kept in the keychain.
const GITHUB_TOKEN_KEY: &str = "github:token";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
pub struct Profile {
    pub name: Option<String>,
    /// Profile photo as a `data:` URL.
    pub avatar: Option<String>,
}

/// The setting as stored: versions with a GitHub sign-in also wrote a login.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct StoredProfile {
    name: Option<String>,
    avatar: Option<String>,
    login: Option<String>,
}

async fn stored(store: &Store) -> Result<StoredProfile, CommandError> {
    let stored: Option<StoredProfile> = store.setting(PROFILE_SETTING).await?;
    Ok(stored.unwrap_or_default())
}

impl From<StoredProfile> for Profile {
    fn from(stored: StoredProfile) -> Self {
        Self {
            name: stored.name.or(stored.login),
            avatar: stored.avatar,
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn profile(store: State<'_, Store>) -> Result<Profile, CommandError> {
    Ok(stored(&store).await?.into())
}

/// A photo larger than this is refused: the window shrinks it before sending.
const MAX_AVATAR_BYTES: usize = 1024 * 1024;
const MAX_NAME_CHARS: usize = 100;

fn checked(name: &str, avatar: Option<String>) -> Result<Profile, CommandError> {
    let name = name.trim();
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(CommandError::invalid("This name is too long."));
    }
    if let Some(photo) = &avatar {
        if !photo.starts_with("data:image/") || photo.len() > MAX_AVATAR_BYTES {
            return Err(CommandError::invalid("This photo can't be used."));
        }
    }
    Ok(Profile {
        name: (!name.is_empty()).then(|| name.to_owned()),
        avatar,
    })
}

/// Changes the name and photo Orbit shows, on this device.
#[tauri::command]
#[specta::specta]
pub async fn update_profile(
    store: State<'_, Store>,
    name: String,
    avatar: Option<String>,
) -> Result<Profile, CommandError> {
    let profile = checked(&name, avatar)?;
    store.set_setting(PROFILE_SETTING, &profile).await?;
    Ok(profile)
}

/// Drops what the former GitHub sign-in left: its token, then the account details.
async fn forget_github(store: &Store, secrets: &MailSecrets) -> Result<(), CommandError> {
    let stored = stored(store).await?;
    if stored.login.is_none() {
        return Ok(());
    }
    secrets
        .0
        .delete(GITHUB_TOKEN_KEY)
        .map_err(CommandError::internal)?;
    store
        .set_setting(PROFILE_SETTING, &Profile::from(stored))
        .await?;
    Ok(())
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>();
        if let Err(error) = forget_github(&store, &app.state::<MailSecrets>()).await {
            tracing::warn!(?error, "the former GitHub sign-in is not removed yet");
        }
    });
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use crate::mail::secrets::{MemorySecrets, Secrets};

    #[test]
    fn a_profile_takes_a_trimmed_name_and_an_image_only() {
        let photo = || Some("data:image/png;base64,AA".to_owned());
        let profile = checked("  Ana Martins ", photo()).unwrap();
        assert_eq!(profile.name.as_deref(), Some("Ana Martins"));
        assert_eq!(profile.avatar, photo());
        assert_eq!(checked(" ", None).unwrap(), Profile::default());
        assert!(checked("Ana", Some("javascript:alert(1)".into())).is_err());
        assert!(checked(&"a".repeat(101), None).is_err());
        let huge = format!("data:image/png;base64,{}", "A".repeat(MAX_AVATAR_BYTES));
        assert!(checked("Ana", Some(huge)).is_err());
    }

    #[tokio::test]
    async fn the_former_github_account_becomes_a_local_profile() {
        let store = Store::in_memory().await.unwrap();
        let memory = std::sync::Arc::new(MemorySecrets::default());
        let secrets = MailSecrets(memory.clone());
        memory.set(GITHUB_TOKEN_KEY, "token").unwrap();
        let account = serde_json::json!({
            "github_id": 1, "login": "ana", "name": null, "email": "a@x.com", "avatar": null
        });
        store.set_setting(PROFILE_SETTING, &account).await.unwrap();

        forget_github(&store, &secrets).await.unwrap();

        assert_eq!(memory.get(GITHUB_TOKEN_KEY).unwrap(), None);
        let left: serde_json::Value = store.setting(PROFILE_SETTING).await.unwrap();
        assert_eq!(left, serde_json::json!({ "name": "ana", "avatar": null }));
    }
}
