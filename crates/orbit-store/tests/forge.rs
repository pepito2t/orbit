#![allow(clippy::unwrap_used)] // Test helpers are not `#[test]` fns, so clippy.toml does not exempt them.

use orbit_core::ports::{BlockRepository, LinkRepository};
use orbit_core::{Block, BlockKind, Link, OffsetDateTime, Uuid};
use orbit_store::forge::{ForgeAccount, ItemRecord};
use orbit_store::Store;

async fn setup() -> (Store, Uuid) {
    let store = Store::in_memory().await.unwrap();
    let account = ForgeAccount {
        id: Uuid::now_v7(),
        kind: "github".into(),
        api: "https://api.github.com".into(),
        host: "github.com".into(),
        login: "thomas".into(),
        name: None,
        avatar: None,
        created_at: OffsetDateTime::now_utc(),
        last_sync_at: None,
        last_error: None,
        from_cli: false,
    };
    store.forge().add_account(&account).await.unwrap();
    (store, account.id)
}

fn pr(number: i64, title: &str, state: &str, ci: Option<&str>) -> ItemRecord {
    ItemRecord {
        block_id: Uuid::from_u128(1_000 + number as u128),
        kind: "pull_request".into(),
        title: title.into(),
        repo: "orbit/app".into(),
        number,
        state: state.into(),
        url: format!("https://github.com/orbit/app/pull/{number}"),
        author: "camille".into(),
        author_avatar: Some("https://avatars.example/camille".into()),
        involvement: "review_requested".into(),
        ci: ci.map(Into::into),
        additions: Some(38),
        deletions: Some(4),
        labels: vec!["urgent".into()],
        updated_at: OffsetDateTime::from_unix_timestamp(1_796_600_000 + number).unwrap(),
    }
}

#[tokio::test]
async fn the_inbox_follows_the_forge_and_mentioned_items_stay_known() {
    let (store, account) = setup().await;
    store
        .forge()
        .record(
            account,
            &[
                pr(12, "Sync des coffres", "open", Some("pending")),
                pr(13, "Docs", "open", None),
            ],
            true,
        )
        .await
        .unwrap();
    let inbox = store.forge().inbox(None).await.unwrap();
    assert_eq!(
        inbox.iter().map(|i| i.item.number).collect::<Vec<_>>(),
        [13, 12]
    );
    assert_eq!(
        inbox[0].item.author_avatar.as_deref(),
        Some("https://avatars.example/camille")
    );
    let block = store
        .blocks()
        .get(pr(12, "", "", None).block_id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(block.kind, BlockKind::PullRequest);
    assert_eq!(block.title, "Sync des coffres");

    // A doc mentions #12; then #12 is merged and leaves the inbox.
    let doc = Block::new(
        BlockKind::Doc,
        "Notes de release",
        OffsetDateTime::now_utc(),
    );
    store.blocks().insert(&doc).await.unwrap();
    store
        .links()
        .upsert(&Link::new(doc.id, block.id, "voir #12", OffsetDateTime::now_utc()).unwrap())
        .await
        .unwrap();
    store
        .forge()
        .record(account, &[pr(13, "Docs", "open", None)], true)
        .await
        .unwrap();
    assert_eq!(store.forge().inbox(Some(account)).await.unwrap().len(), 1);
    let stale = store
        .forge()
        .mentioned_outside_inbox(account, 10)
        .await
        .unwrap();
    assert_eq!(
        stale.iter().map(|i| i.item.number).collect::<Vec<_>>(),
        [12],
        "#13 is not mentioned"
    );

    // Its refreshed state is recorded without putting it back in the inbox.
    store
        .forge()
        .record(
            account,
            &[pr(12, "Sync des coffres", "merged", Some("success"))],
            false,
        )
        .await
        .unwrap();
    let known = store.forge().item(block.id).await.unwrap().unwrap();
    assert_eq!(
        (
            known.item.state.as_str(),
            known.item.ci.as_deref(),
            known.in_inbox
        ),
        ("merged", Some("success"), false)
    );

    // Removing the account keeps the block (the doc still points to it).
    store.forge().remove_account(account).await.unwrap();
    assert!(store.blocks().get(block.id).await.unwrap().is_some());
    assert!(store.forge().item(block.id).await.unwrap().is_none());
}

#[tokio::test]
async fn an_item_in_one_inbox_keeps_its_account_when_another_account_sees_it() {
    let (store, personal) = setup().await;
    let work = ForgeAccount {
        id: Uuid::now_v7(),
        kind: "github".into(),
        api: "https://api.github.com".into(),
        host: "github.com".into(),
        login: "thomas-work".into(),
        name: None,
        avatar: None,
        created_at: OffsetDateTime::now_utc(),
        last_sync_at: None,
        last_error: None,
        from_cli: false,
    };
    store.forge().add_account(&work).await.unwrap();
    let shared = pr(12, "Shared", "open", None);
    let mut seen_by_work = pr(12, "Shared", "open", None);
    seen_by_work.involvement = "mentioned".into();

    store
        .forge()
        .record(personal, std::slice::from_ref(&shared), true)
        .await
        .unwrap();
    store
        .forge()
        .record(work.id, std::slice::from_ref(&seen_by_work), true)
        .await
        .unwrap();
    let kept = store.forge().item(shared.block_id).await.unwrap().unwrap();
    assert_eq!(kept.account_id, personal);
    assert_eq!(kept.item.involvement, "review_requested");

    store
        .forge()
        .record(personal, std::slice::from_ref(&shared), true)
        .await
        .unwrap();
    let again = store.forge().item(shared.block_id).await.unwrap().unwrap();
    assert_eq!(again.account_id, personal);

    store.forge().record(personal, &[], true).await.unwrap();
    store
        .forge()
        .record(work.id, std::slice::from_ref(&seen_by_work), true)
        .await
        .unwrap();
    let handed_over = store.forge().item(shared.block_id).await.unwrap().unwrap();
    assert_eq!(handed_over.account_id, work.id);
    assert_eq!(handed_over.item.involvement, "mentioned");
}

#[tokio::test]
async fn a_repo_turned_off_leaves_the_inbox_and_comes_back_as_it_was() {
    let (store, personal) = setup().await;
    let work = ForgeAccount {
        id: Uuid::now_v7(),
        login: "thomas-work".into(),
        ..store.forge().account(personal).await.unwrap()
    };
    store.forge().add_account(&work).await.unwrap();
    let mut other = pr(3, "Elsewhere", "open", None);
    other.repo = "orbit/site".into();
    let items = [pr(12, "Shared", "open", None), other];
    let forge = store.forge();
    forge.record(personal, &items, true).await.unwrap();

    forge
        .set_repo_muted(personal, "Orbit/App", true)
        .await
        .unwrap();
    forge
        .set_repo_muted(personal, "Orbit/App", true)
        .await
        .unwrap();
    assert_eq!(forge.muted_repos(personal).await.unwrap(), ["Orbit/App"]);
    let shown = forge.inbox(None).await.unwrap();
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].item.repo, "orbit/site");
    assert_eq!(forge.whole_inbox(personal).await.unwrap().len(), 2);

    forge
        .set_repo_muted(personal, "orbit/app", false)
        .await
        .unwrap();
    assert_eq!(forge.inbox(None).await.unwrap().len(), 2);

    // Off for one account, the item shows through the other one that sees it.
    forge
        .set_repo_muted(personal, "orbit/app", true)
        .await
        .unwrap();
    let mut seen_by_work = pr(12, "Shared", "open", None);
    seen_by_work.involvement = "mentioned".into();
    forge.record(work.id, &[seen_by_work], true).await.unwrap();
    forge.record(personal, &items, true).await.unwrap();
    let taken_over = forge.inbox(Some(work.id)).await.unwrap();
    assert_eq!(taken_over.len(), 1);
    assert_eq!(taken_over[0].item.involvement, "mentioned");
}

#[tokio::test]
async fn an_item_is_indexed_with_its_repo_number_and_author() {
    let (store, account) = setup().await;
    store
        .forge()
        .record(account, &[pr(12, "Sync des coffres", "open", None)], true)
        .await
        .unwrap();
    let (sources, _) = orbit_store::workspace::take_index_batch(&store, 100)
        .await
        .unwrap();
    let item = sources
        .iter()
        .find(|source| source.block.kind == BlockKind::PullRequest)
        .unwrap();
    assert!(item.body.contains("orbit/app #12 camille"), "{}", item.body);
}
