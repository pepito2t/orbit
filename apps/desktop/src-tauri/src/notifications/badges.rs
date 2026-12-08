//! The counts behind the rail badges, the Dock badge and the menu bar dot.

use orbit_core::ports::BlockRepository;
use orbit_core::{BlockKind, OffsetDateTime, TaskStatus};
use orbit_store::{workspace, Store};
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::agent::AgentState;
use crate::code::CodeState;
use crate::error::CommandError;
use crate::web_apps::{WebAppState, WebAppUnread};

/// An event this close to its start puts a dot on the Calendar icon.
const SOON: time::Duration = time::Duration::minutes(15);
const TASK_LIMIT: u32 = 10_000;

#[derive(Debug, Default, PartialEq, Eq, Serialize, specta::Type)]
pub struct BadgeCounts {
    /// Inbox conversations with unread Important mail.
    pub mail: u32,
    /// A timed event starts within 15 minutes.
    pub event_soon: bool,
    /// Invitations still waiting for an answer.
    pub invitations: u32,
    pub tasks_overdue: u32,
    pub tasks_today: u32,
    /// Review requests and the user's pull requests whose CI fails.
    pub forges: u32,
    /// An agent (chat or coding session) waits for a confirmation.
    pub agent_waiting: bool,
    /// Unread notifications in the center.
    pub unread: u32,
    /// Web apps whose page title shows something unread.
    pub web_apps: Vec<WebAppUnread>,
}

fn millis(at: OffsetDateTime) -> i64 {
    (at.unix_timestamp_nanos() / 1_000_000) as i64
}

/// Overdue and due-today open tasks, `today` being the user's local date (`YYYY-MM-DD`).
async fn task_counts(store: &Store, today: &str) -> Result<(u32, u32), CommandError> {
    let tasks = store
        .blocks()
        .list(Some(BlockKind::Task), TASK_LIMIT)
        .await?;
    let mut counts = (0, 0);
    for summary in workspace::summarize(store, tasks).await? {
        let open = !summary.status.is_some_and(TaskStatus::is_closed);
        match summary.due.as_deref() {
            Some(due) if open && due < today => counts.0 += 1,
            Some(due) if open && due == today => counts.1 += 1,
            _ => {}
        }
    }
    Ok(counts)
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
    web_apps: State<'_, WebAppState>,
    today: String,
) -> Result<BadgeCounts, CommandError> {
    let now = OffsetDateTime::now_utc();
    let (tasks_overdue, tasks_today) = task_counts(&store, &today).await?;
    Ok(BadgeCounts {
        mail: store.mail().unread_threads("signal").await?,
        event_soon: !store
            .calendar()
            .starting_between(millis(now), millis(now + SOON))
            .await?
            .is_empty(),
        invitations: store.calendar().pending_invitations(millis(now)).await?,
        tasks_overdue,
        tasks_today,
        forges: forge_count(&store).await?,
        agent_waiting: agent.waiting() || code.waiting(),
        unread: store.notifications().unread_count().await?,
        web_apps: web_apps.unread(),
    })
}

/// The Dock badge (macOS, Linux; Windows has none) and the menu bar dot.
#[tauri::command]
#[specta::specta]
pub async fn set_app_badge(
    app: AppHandle,
    count: Option<u32>,
    dot: bool,
) -> Result<(), CommandError> {
    #[cfg(not(target_os = "windows"))]
    if let Some(window) = tauri::Manager::get_window(&app, "main") {
        let badge = count.filter(|count| *count > 0).map(i64::from);
        if let Err(error) = window.set_badge_count(badge) {
            tracing::warn!(%error, "cannot set the Dock badge");
        }
    }
    #[cfg(target_os = "windows")]
    let _ = count;
    crate::tray::set_dot(&app, dot);
    Ok(())
}
