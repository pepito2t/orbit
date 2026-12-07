//! Notification center: stored notifications, delivery rules, and system notifications.

use orbit_core::ports::BlockRepository;
use orbit_core::Uuid;
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_notification::{NotificationExt, PermissionState};

use crate::error::CommandError;

pub(crate) const SETTINGS_KEY: &str = "notifications";
const LIST_LIMIT: u32 = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum Delivery {
    /// In the center and as a system notification.
    #[default]
    System,
    /// Only in Orbit's notification center.
    InApp,
    Muted,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(default)]
pub struct NotificationSettings {
    pub task_due: Delivery,
    /// New unread Signal mail; Noise never notifies.
    pub mail: Delivery,
    /// Calendar events, a few minutes before they start.
    pub events: Delivery,
    /// No system notifications at all; the center still collects them.
    pub do_not_disturb: bool,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct NotificationView {
    pub id: Uuid,
    pub source: String,
    pub block_id: Option<Uuid>,
    pub title: String,
    pub body: String,
    pub created_at: String,
    pub unread: bool,
}

#[derive(Debug, Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum DueState {
    Today,
    Overdue,
}

/// Shows a system notification, asking for permission the first time.
pub(crate) fn show_system(app: &AppHandle, title: &str, body: &str) {
    let notifier = app.notification();
    let allowed = match notifier.permission_state() {
        Ok(PermissionState::Granted) => true,
        Ok(_) => matches!(notifier.request_permission(), Ok(PermissionState::Granted)),
        Err(error) => {
            tracing::warn!(%error, "cannot read notification permission");
            false
        }
    };
    if !allowed {
        return;
    }
    if let Err(error) = notifier.builder().title(title).body(body).show() {
        tracing::warn!(%error, "system notification failed");
    }
}

#[tauri::command]
#[specta::specta]
pub async fn notification_settings(
    store: State<'_, Store>,
) -> Result<NotificationSettings, CommandError> {
    Ok(store.setting(SETTINGS_KEY).await?)
}

#[tauri::command]
#[specta::specta]
pub async fn set_notification_settings(
    store: State<'_, Store>,
    settings: NotificationSettings,
) -> Result<(), CommandError> {
    Ok(store.set_setting(SETTINGS_KEY, &settings).await?)
}

/// Announces a task's due date once per date. Returns whether a new notification was made.
#[tauri::command]
#[specta::specta]
pub async fn notify_task_due(
    app: AppHandle,
    store: State<'_, Store>,
    id: Uuid,
    due: String,
    state: DueState,
) -> Result<bool, CommandError> {
    let settings: NotificationSettings = store.setting(SETTINGS_KEY).await?;
    if settings.task_due == Delivery::Muted {
        return Ok(false);
    }
    let Some(task) = store.blocks().get(id).await? else {
        return Ok(false);
    };
    let title = match state {
        DueState::Today => "Échéance aujourd'hui",
        DueState::Overdue => "Échéance dépassée",
    };
    let created = store
        .notifications()
        .create_once(
            "task_due",
            Some(id),
            &format!("task_due:{id}:{due}"),
            title,
            &task.title,
        )
        .await?;
    if created && settings.task_due == Delivery::System && !settings.do_not_disturb {
        show_system(&app, title, &task.title);
    }
    Ok(created)
}

#[tauri::command]
#[specta::specta]
pub async fn send_test_notification(app: AppHandle) -> Result<(), CommandError> {
    show_system(&app, "Orbit", "Les notifications système fonctionnent.");
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn list_notifications(
    store: State<'_, Store>,
) -> Result<Vec<NotificationView>, CommandError> {
    Ok(store
        .notifications()
        .recent(LIST_LIMIT)
        .await?
        .into_iter()
        .map(|notification| NotificationView {
            id: notification.id,
            source: notification.source,
            block_id: notification.block_id,
            title: notification.title,
            body: notification.body,
            created_at: notification
                .created_at
                .format(&time::format_description::well_known::Rfc3339)
                .unwrap_or_default(),
            unread: notification.read_at.is_none(),
        })
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn unread_notification_count(store: State<'_, Store>) -> Result<u32, CommandError> {
    Ok(store.notifications().unread_count().await?)
}

/// Marks one notification read, or all of them without an id.
#[tauri::command]
#[specta::specta]
pub async fn mark_notifications_read(
    store: State<'_, Store>,
    id: Option<Uuid>,
) -> Result<(), CommandError> {
    Ok(store.notifications().mark_read(id).await?)
}
