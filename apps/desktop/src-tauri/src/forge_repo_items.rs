//! The open issues and pull requests of one repository, read live: they don't all concern the
//! user, so only one the user opens is recorded (and so becomes a block).

use std::collections::HashMap;

use orbit_core::Uuid;
use orbit_forge::item_id;
use orbit_store::forge::{ForgeAccount, ItemRecord, StoredItem};
use orbit_store::Store;
use tauri::State;

use crate::error::CommandError;
use crate::forge::{account_client, item_kind, record, ForgeItemView};
use crate::forge_pipelines::{forge_id, repo_account};
use crate::mail::MailSecrets;

/// `live` as the forge lists it, completed with what the last sync knows of the items in the
/// account's inbox: why they are there, their checks and line counts.
fn with_known(
    account: &ForgeAccount,
    live: Vec<ItemRecord>,
    known: Vec<StoredItem>,
) -> Vec<StoredItem> {
    let mut known: HashMap<Uuid, ItemRecord> = known
        .into_iter()
        .map(|stored| (stored.item.block_id, stored.item))
        .collect();
    live.into_iter()
        .map(|item| {
            let synced = known.remove(&item.block_id);
            StoredItem {
                account_id: account.id,
                account_login: account.login.clone(),
                host: account.host.clone(),
                in_inbox: synced.is_some(),
                item: match synced {
                    Some(synced) => ItemRecord {
                        involvement: synced.involvement,
                        ci: synced.ci,
                        additions: synced.additions,
                        deletions: synced.deletions,
                        ..item
                    },
                    None => item,
                },
            }
        })
        .collect()
}

/// Every open issue and pull request of a local repository's project, last updated first.
#[tauri::command]
#[specta::specta]
pub async fn forge_repo_items(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    repo: String,
) -> Result<Vec<ForgeItemView>, CommandError> {
    let (account, project) = repo_account(&store, &repo).await?;
    let client = account_client(&secrets, &account).await?;
    let host = client.host();
    let live = client
        .open_items(&project)
        .await
        .map_err(|error| client.failure("open items", &error))?
        .into_iter()
        .map(|item| record(&host, item))
        .collect();
    let known = store.forge().whole_inbox(account.id).await?;
    Ok(with_known(&account, live, known)
        .into_iter()
        .map(Into::into)
        .collect())
}

/// Makes one item of a repository's list openable: recorded unless it already is. Returns its
/// block.
#[tauri::command]
#[specta::specta]
pub async fn keep_forge_item(
    store: State<'_, Store>,
    secrets: State<'_, MailSecrets>,
    repo: String,
    kind: String,
    number: f64,
) -> Result<Uuid, CommandError> {
    let number = forge_id(number)?;
    let kind = item_kind(&kind);
    let (account, project) = repo_account(&store, &repo).await?;
    let id = item_id(&account.host, &project, kind, number);
    if store.forge().item(id).await?.is_some() {
        return Ok(id);
    }
    let client = account_client(&secrets, &account).await?;
    let item = client
        .refresh(kind, &project, number)
        .await
        .map_err(|error| client.failure("open item", &error))?;
    let item = record(&client.host(), item);
    let id = item.block_id;
    store.forge().record(account.id, &[item], false).await?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use orbit_core::OffsetDateTime;

    use super::*;

    fn item(number: u128, involvement: &str, ci: Option<&str>) -> ItemRecord {
        ItemRecord {
            block_id: Uuid::from_u128(number),
            kind: "pull_request".into(),
            title: format!("Live {number}"),
            repo: "orbit/app".into(),
            number: 1,
            state: "open".into(),
            url: String::new(),
            author: "camille".into(),
            author_avatar: None,
            involvement: involvement.into(),
            ci: ci.map(Into::into),
            additions: None,
            deletions: None,
            labels: Vec::new(),
            updated_at: OffsetDateTime::UNIX_EPOCH,
        }
    }

    #[test]
    fn listed_items_keep_what_the_sync_knows_of_the_inbox() {
        let account = ForgeAccount {
            id: Uuid::nil(),
            kind: "github".into(),
            api: "https://api.github.com".into(),
            host: "github.com".into(),
            login: "thomas".into(),
            name: None,
            avatar: None,
            created_at: OffsetDateTime::UNIX_EPOCH,
            last_sync_at: None,
            last_error: None,
            from_cli: false,
        };
        let stored = StoredItem {
            account_id: account.id,
            account_login: "thomas".into(),
            host: "github.com".into(),
            in_inbox: true,
            item: ItemRecord {
                title: "Old title".into(),
                ..item(1, "authored", Some("failure"))
            },
        };
        let listed = with_known(
            &account,
            vec![item(1, "mentioned", None), item(2, "mentioned", None)],
            vec![stored],
        );
        let mine = &listed[0];
        assert!(mine.in_inbox);
        assert_eq!(mine.item.title, "Live 1");
        assert_eq!(mine.item.involvement, "authored");
        assert_eq!(mine.item.ci.as_deref(), Some("failure"));
        assert!(!listed[1].in_inbox, "someone else's: listed all the same");
    }
}
