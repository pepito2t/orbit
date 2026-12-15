//! The counts behind the rail badges.

use orbit_core::OffsetDateTime;
use orbit_store::Store;
use serde::Serialize;
use tauri::State;

use crate::agent::AgentState;
use crate::code::CodeState;
use crate::error::CommandError;

/// An event this close to its start puts a dot on the Calendar icon.
pub(crate) const SOON: time::Duration = time::Duration::minutes(15);

#[derive(Debug, Default, PartialEq, Eq, Serialize, specta::Type)]
pub struct BadgeCounts {
    /// Inbox conversations with unread mail, as the Inbox row of the Mail sidebar counts them.
    pub mail: u32,
    /// A timed event starts within 15 minutes.
    pub event_soon: bool,
    /// Invitations still waiting for an answer.
    pub invitations: u32,
    /// Review requests and the user's pull requests whose CI fails.
    pub forges: u32,
    /// An agent (chat or coding session) waits for a confirmation.
    pub agent_waiting: bool,
}

fn millis(at: OffsetDateTime) -> i64 {
    (at.unix_timestamp_nanos() / 1_000_000) as i64
}

async fn forge_count(store: &Store) -> Result<u32, CommandError> {
    let waiting = store
        .forge()
        .inbox(None)
        .await?
        .into_iter()
        .filter(|stored| {
            let item = &stored.item;
            let open = item.state == "open" || item.state == "draft";
            open && (item.involvement == "review_requested"
                || item.kind == "pull_request"
                    && item.involvement == "authored"
                    && item.ci.as_deref() == Some("failure"))
        })
        .count();
    Ok(u32::try_from(waiting).unwrap_or(u32::MAX))
}

#[tauri::command]
#[specta::specta]
pub async fn badge_counts(
    store: State<'_, Store>,
    agent: State<'_, AgentState>,
    code: State<'_, CodeState>,
) -> Result<BadgeCounts, CommandError> {
    let now = OffsetDateTime::now_utc();
    Ok(BadgeCounts {
        mail: store.mail().unread_inbox_threads().await?,
        event_soon: !store
            .calendar()
            .starting_between(millis(now), millis(now + SOON))
            .await?
            .is_empty(),
        invitations: u32::try_from(
            store
                .calendar()
                .pending_invitations(millis(now))
                .await?
                .len(),
        )
        .unwrap_or(u32::MAX),
        forges: forge_count(&store).await?,
        agent_waiting: agent.waiting() || code.waiting(),
    })
}
