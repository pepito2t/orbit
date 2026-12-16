//! The weekly digest: one notification each Monday at 08:00 local time, late rather than never.

use std::time::Duration;

use orbit_core::OffsetDateTime;
use orbit_store::Store;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use time::{Date, UtcOffset};

use crate::error::CommandError;
use crate::notifications::{
    self, settings, Delivery, NoticeData, NotificationKind, NotificationSettings,
};

const DIGEST_HOUR: u8 = 8;
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(30);
const CHECK_EVERY: Duration = Duration::from_secs(60);
/// When the digest was first able to fire (Unix ms): a Monday before it is not made up for.
const SINCE_KEY: &str = "digest_since";

/// The Monday of the week holding `now`, when its digest is due: 08:00 in the user's zone.
fn this_week_digest(
    now: OffsetDateTime,
    offset_at: impl Fn(OffsetDateTime) -> UtcOffset,
) -> Option<(Date, OffsetDateTime)> {
    let local = now.to_offset(offset_at(now));
    let monday =
        local.date() - time::Duration::days(i64::from(local.weekday().number_days_from_monday()));
    let wall = monday.with_hms(DIGEST_HOUR, 0, 0).ok()?;
    // The first guess may sit on the wrong side of a clock change: ask again at the guess.
    let guess = wall.assume_offset(offset_at(wall.assume_utc()));
    Some((monday, wall.assume_offset(offset_at(guess))))
}

/// The week to announce now, if any: its Monday 08:00 has passed, and not before `since`.
pub(crate) fn due_week(
    now: OffsetDateTime,
    since: OffsetDateTime,
    offset_at: impl Fn(OffsetDateTime) -> UtcOffset,
) -> Option<Date> {
    let (monday, at) = this_week_digest(now, offset_at)?;
    (now >= at && at >= since).then_some(monday)
}

fn millis(at: OffsetDateTime) -> i64 {
    (at.unix_timestamp_nanos() / 1_000_000) as i64
}

fn from_millis(ms: i64) -> OffsetDateTime {
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000)
        .unwrap_or(OffsetDateTime::UNIX_EPOCH)
}

/// Waits while banners would be held: the digest then comes at the next opportunity.
fn held(settings: &NotificationSettings, now: OffsetDateTime) -> bool {
    settings.is_paused(millis(now))
        || settings.quiet_hours.silences(
            NotificationKind::SystemDigest,
            now.to_offset(notifications::local_offset()),
        )
}

async fn check(app: &AppHandle, store: &Store) {
    let now = OffsetDateTime::now_utc();
    let settings = match settings::load(store).await {
        Ok(settings) => settings,
        Err(error) => {
            tracing::warn!(%error, "cannot read notification settings for the digest");
            return;
        }
    };
    let stored = match store.setting::<i64>(SINCE_KEY).await {
        Ok(stored) => stored,
        Err(error) => {
            tracing::warn!(%error, "cannot read when the digest started");
            return;
        }
    };
    let switched_off = settings.rule(NotificationKind::SystemDigest).delivery == Delivery::Muted;
    if stored == 0 || switched_off {
        if let Err(error) = store.set_setting(SINCE_KEY, &millis(now)).await {
            tracing::warn!(%error, "cannot remember when the digest started");
        }
        return;
    }
    let Some(week) = due_week(now, from_millis(stored), notifications::offset_at) else {
        return;
    };
    if held(&settings, now) {
        return;
    }
    let locale = notifications::locale(store).await;
    let notice = notifications::Notice {
        kind: NotificationKind::SystemDigest,
        block_id: None,
        dedupe_key: format!("digest:{week}"),
        title: notifications::tr(locale, "Your week is ready").to_owned(),
        body: notifications::tr(locale, "Last week and what is ahead").to_owned(),
        data: NoticeData::default(),
    };
    notifications::notify(app, store, vec![notice]).await;
}

pub(crate) fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<Store>().inner().clone();
        tokio::time::sleep(FIRST_CHECK_DELAY).await;
        loop {
            check(&app, &store).await;
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

#[derive(Debug, Serialize, specta::Type)]
pub struct MailDigest {
    /// `None`: the stored mail does not reach back to the start of the range.
    pub received: Option<u32>,
    pub unread: u32,
    pub waiting: u32,
}

/// What the inbox holds for the summary; `from_ms` and `to_ms` bound last week.
#[tauri::command]
#[specta::specta]
pub async fn mail_digest(
    store: State<'_, Store>,
    from_ms: f64,
    to_ms: f64,
) -> Result<MailDigest, CommandError> {
    let mail = store.mail();
    Ok(MailDigest {
        received: mail.received_between(from_ms as i64, to_ms as i64).await?,
        unread: mail.unread_inbox_threads().await?,
        waiting: mail.held_counts().await?.snoozed,
    })
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use time::format_description::well_known::Rfc3339;

    fn at(text: &str) -> OffsetDateTime {
        OffsetDateTime::parse(text, &Rfc3339).unwrap()
    }

    /// Zurich in 2026: summer time from Sunday 29 March, 01:00 UTC.
    fn zurich(instant: OffsetDateTime) -> UtcOffset {
        let hours = if instant >= at("2026-03-29T01:00:00Z") {
            2
        } else {
            1
        };
        UtcOffset::from_hms(hours, 0, 0).unwrap()
    }

    const LONG_AGO: &str = "2026-01-01T00:00:00Z";

    fn due(now: &str, since: &str) -> Option<String> {
        due_week(at(now), at(since), zurich).map(|week| week.to_string())
    }

    #[test]
    fn it_is_due_from_monday_at_eight_local_time() {
        assert_eq!(due("2026-03-16T06:59:00Z", LONG_AGO), None);
        assert_eq!(
            due("2026-03-16T07:00:00Z", LONG_AGO).as_deref(),
            Some("2026-03-16")
        );
    }

    #[test]
    fn a_late_start_still_announces_the_same_week_only() {
        assert_eq!(
            due("2026-03-18T15:00:00Z", LONG_AGO).as_deref(),
            Some("2026-03-16")
        );
        assert_eq!(
            due("2026-03-22T22:59:00Z", LONG_AGO).as_deref(),
            Some("2026-03-16")
        );
        assert_eq!(due("2026-03-23T06:59:00Z", LONG_AGO), None);
    }

    #[test]
    fn a_monday_before_the_first_start_is_not_made_up_for() {
        assert_eq!(due("2026-03-18T15:00:00Z", "2026-03-17T10:00:00Z"), None);
        assert_eq!(
            due("2026-03-16T07:30:00Z", "2026-03-16T07:00:00Z").as_deref(),
            Some("2026-03-16")
        );
        assert_eq!(due("2026-03-16T07:30:00Z", "2026-03-16T07:00:01Z"), None);
    }

    #[test]
    fn eight_stays_eight_across_the_clock_change() {
        // Monday 30 March is on summer time: 08:00 is 06:00 UTC, not 07:00.
        assert_eq!(due("2026-03-30T05:59:00Z", LONG_AGO), None);
        assert_eq!(
            due("2026-03-30T06:00:00Z", LONG_AGO).as_deref(),
            Some("2026-03-30")
        );
        // The week of the change: Sunday evening still belongs to Monday 23 March.
        assert_eq!(
            due("2026-03-29T21:00:00Z", LONG_AGO).as_deref(),
            Some("2026-03-23")
        );
    }

    #[test]
    fn a_pause_or_quiet_hours_hold_it_back() {
        let now = at("2026-03-16T07:00:00Z");
        let mut settings = NotificationSettings::default();
        assert!(!held(&settings, now));
        settings.do_not_disturb = true;
        assert!(held(&settings, now));
        settings.do_not_disturb = false;
        settings.paused_until = Some(millis(now) + 1);
        assert!(held(&settings, now));
        settings.paused_until = None;
        settings.quiet_hours.enabled = true;
        settings.quiet_hours.weekends = false;
        settings.quiet_hours.from = 0;
        settings.quiet_hours.to = 24 * 60 - 1;
        assert!(held(&settings, now));
    }
}
