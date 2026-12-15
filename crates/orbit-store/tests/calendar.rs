#![allow(clippy::unwrap_used)] // Test helpers are not `#[test]` fns, so clippy.toml does not exempt them.

use orbit_core::{OffsetDateTime, Uuid};
use orbit_store::calendar::{CalendarInfo, EventRow};
use orbit_store::mail::{CalDavLink, Endpoint, MailAccount};
use orbit_store::Store;

async fn setup() -> (Store, Uuid) {
    let store = Store::in_memory().await.unwrap();
    let endpoint = || Endpoint {
        host: "imap.gmail.com".into(),
        port: 993,
        security: "tls".into(),
    };
    let account = MailAccount {
        id: Uuid::now_v7(),
        name: "Thomas".into(),
        email: "me@gmail.com".into(),
        username: "me@gmail.com".into(),
        imap: endpoint(),
        smtp: endpoint(),
        created_at: OffsetDateTime::now_utc(),
        last_sync_at: None,
        last_error: None,
        auth: "google".into(),
        avatar: None,
        scopes: "https://www.googleapis.com/auth/calendar".into(),
        provider: "google".into(),
        has_mail: true,
        caldav: None,
    };
    store.mail().add_account(&account).await.unwrap();
    (store, account.id)
}

fn calendar(remote: &str, primary: bool) -> CalendarInfo {
    CalendarInfo {
        remote_id: remote.into(),
        name: remote.into(),
        color: None,
        is_primary: primary,
        writable: true,
    }
}

fn event(id: &str, start: i64, end: i64) -> EventRow {
    EventRow {
        remote_id: id.into(),
        title: id.into(),
        description: None,
        location: None,
        start_at: start,
        end_at: end,
        all_day: false,
        start_date: None,
        end_date: None,
        status: "confirmed".into(),
        link: None,
        mine: true,
        response: None,
        extras: Default::default(),
    }
}

#[tokio::test]
async fn a_refresh_replaces_the_window_and_keeps_the_rest() {
    let (store, account) = setup().await;
    store
        .calendar()
        .replace_calendars(account, &[calendar("me@gmail.com", true)])
        .await
        .unwrap();
    let id = store.calendar().calendars(None).await.unwrap()[0].id;

    store
        .calendar()
        .replace_window(
            id,
            0,
            1_000,
            &[event("old", 100, 200), event("moved", 300, 400)],
        )
        .await
        .unwrap();
    store
        .calendar()
        .put_event(id, &event("later", 5_000, 6_000))
        .await
        .unwrap();
    // Google now returns only "old": "moved" was deleted or moved out of the window.
    store
        .calendar()
        .replace_window(id, 0, 1_000, &[event("old", 100, 250)])
        .await
        .unwrap();
    let titles: Vec<String> = store
        .calendar()
        .events_between(0, 10_000, "1970-01-01", "1970-01-02", None)
        .await
        .unwrap()
        .into_iter()
        .map(|e| e.event.title)
        .collect();
    assert_eq!(titles, ["old", "later"]);

    let window: Vec<String> = store
        .calendar()
        .window(id, 0, 1_000)
        .await
        .unwrap()
        .into_iter()
        .map(|event| event.remote_id)
        .collect();
    assert_eq!(window, ["old"]);
}

#[tokio::test]
async fn unanswered_invitations_count_once_per_series() {
    let (store, account) = setup().await;
    store
        .calendar()
        .replace_calendars(account, &[calendar("me@gmail.com", true)])
        .await
        .unwrap();
    let id = store.calendar().calendars(None).await.unwrap()[0].id;
    let invited = |remote: &str, start: i64, series: Option<&str>| {
        let mut row = event(remote, start, start + 100);
        row.mine = false;
        row.response = Some("needsAction".into());
        row.extras.series_id = series.map(str::to_owned);
        row
    };
    let mut answered = invited("answered", 2_000, None);
    answered.response = Some("accepted".into());
    store
        .calendar()
        .replace_window(
            id,
            0,
            10_000,
            &[
                invited("past", 100, None),
                invited("weekly_1", 2_000, Some("weekly")),
                invited("weekly_2", 3_000, Some("weekly")),
                invited("lunch", 4_000, None),
                answered,
                event("mine", 5_000, 5_100),
            ],
        )
        .await
        .unwrap();
    let pending: Vec<String> = store
        .calendar()
        .pending_invitations(1_000)
        .await
        .unwrap()
        .into_iter()
        .map(|stored| stored.event.remote_id)
        .collect();
    assert_eq!(pending, ["weekly_1", "lunch"]);
}

#[tokio::test]
async fn hidden_calendars_and_declined_or_cancelled_events_stay_quiet() {
    let (store, account) = setup().await;
    store
        .calendar()
        .replace_calendars(
            account,
            &[calendar("me@gmail.com", true), calendar("fériés", false)],
        )
        .await
        .unwrap();
    let calendars = store.calendar().calendars(Some(account)).await.unwrap();
    assert!(calendars[0].is_primary, "primary first");
    let (main, holidays) = (calendars[0].id, calendars[1].id);

    let mut declined = event("declined", 1_000, 2_000);
    declined.response = Some("declined".into());
    let mut cancelled = event("cancelled", 1_000, 2_000);
    cancelled.status = "cancelled".into();
    let mut all_day = event("all-day", 0, 86_400_000);
    all_day.all_day = true;
    all_day.start_date = Some("1970-01-01".into());
    all_day.end_date = Some("1970-01-02".into());
    store
        .calendar()
        .replace_window(
            main,
            0,
            100_000,
            &[event("meeting", 1_000, 2_000), declined, cancelled, all_day],
        )
        .await
        .unwrap();
    store
        .calendar()
        .replace_window(holidays, 0, 100_000, &[event("holiday", 1_500, 2_500)])
        .await
        .unwrap();
    store
        .calendar()
        .set_selected(holidays, false)
        .await
        .unwrap();

    let reminders: Vec<String> = store
        .calendar()
        .starting_between(0, 10_000)
        .await
        .unwrap()
        .into_iter()
        .map(|e| e.event.title)
        .collect();
    assert_eq!(
        reminders,
        ["meeting"],
        "no all-day, declined, cancelled or hidden calendar"
    );
    let shown: Vec<String> = store
        .calendar()
        .events_between(0, 100_000, "1970-01-01", "1970-01-02", None)
        .await
        .unwrap()
        .into_iter()
        .map(|e| e.event.title)
        .collect();
    assert_eq!(
        shown,
        ["all-day", "declined", "meeting"],
        "all-day first; cancelled and hidden left out"
    );

    // A calendar gone from Google leaves with its events; removing the account clears all.
    store
        .calendar()
        .replace_calendars(account, &[calendar("me@gmail.com", true)])
        .await
        .unwrap();
    assert_eq!(store.calendar().calendars(None).await.unwrap().len(), 1);
    store.mail().remove_account(account).await.unwrap();
    assert!(store
        .calendar()
        .events_between(0, 100_000, "1970-01-01", "1970-01-02", None)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn all_day_events_are_filtered_by_date_not_by_utc_midnight() {
    let (store, account) = setup().await;
    store
        .calendar()
        .replace_calendars(account, &[calendar("me@gmail.com", true)])
        .await
        .unwrap();
    let id = store.calendar().calendars(None).await.unwrap()[0].id;
    let mut yesterday = event("hier", 0, 0);
    yesterday.all_day = true;
    yesterday.start_date = Some("2026-12-07".into());
    yesterday.end_date = Some("2026-12-08".into());
    // As UTC midnights: Dec 7 00:00Z to Dec 8 00:00Z.
    yesterday.start_at = 1_796_601_600_000;
    yesterday.end_at = 1_796_688_000_000;
    store.calendar().put_event(id, &yesterday).await.unwrap();
    // Today in Zurich starts on Dec 7 at 23:00 UTC: the instant overlaps, the date does not.
    let found = store
        .calendar()
        .events_between(
            1_796_684_400_000,
            1_796_770_800_000,
            "2026-12-08",
            "2026-12-09",
            None,
        )
        .await
        .unwrap();
    assert!(found.is_empty(), "yesterday's all-day event is not today's");
}

#[tokio::test]
async fn a_calendar_only_account_keeps_its_caldav_link_and_change_tags() {
    let (store, google) = setup().await;
    let link = CalDavLink {
        url: "https://cloud.example.com/remote.php/dav/calendars/me/".into(),
        username: "me".into(),
        addresses: vec!["me@example.com".into(), "thomas@example.com".into()],
    };
    let mut account = store.mail().account(google).await.unwrap();
    account.id = Uuid::now_v7();
    account.email = "me".into();
    account.provider = "caldav".into();
    account.has_mail = false;
    account.caldav = Some(link.clone());
    store.mail().add_account(&account).await.unwrap();
    let read = store.mail().account(account.id).await.unwrap();
    assert_eq!(read.provider, "caldav");
    assert!(!read.has_mail);
    assert_eq!(read.caldav, Some(link));
    assert!(store.mail().account(google).await.unwrap().has_mail);

    store
        .calendar()
        .replace_calendars(
            account.id,
            &[calendar("https://cloud.example.com/work/", true)],
        )
        .await
        .unwrap();
    let work = store.calendar().calendars(Some(account.id)).await.unwrap()[0].id;
    assert_eq!(store.calendar().sync_tag(work).await.unwrap(), None);
    store
        .calendar()
        .set_sync_tag(work, Some("ctag-1@2026-12-08"))
        .await
        .unwrap();
    assert_eq!(
        store.calendar().sync_tag(work).await.unwrap().as_deref(),
        Some("ctag-1@2026-12-08")
    );

    store.mail().set_caldav(account.id, None).await.unwrap();
    assert_eq!(store.mail().account(account.id).await.unwrap().caldav, None);
}

#[tokio::test]
async fn a_calendar_shown_alone_hides_the_others_until_all_are_shown_again() {
    let (store, account) = setup().await;
    let names = ["me@gmail.com", "Team", "Holidays"];
    store
        .calendar()
        .replace_calendars(
            account,
            &names.map(|name| calendar(name, name == "me@gmail.com")),
        )
        .await
        .unwrap();
    let shown = |calendars: Vec<orbit_store::calendar::StoredCalendar>| {
        calendars
            .into_iter()
            .filter(|calendar| calendar.selected)
            .map(|calendar| calendar.name)
            .collect::<Vec<_>>()
    };
    let calendars = store.calendar().calendars(None).await.unwrap();
    let team = calendars.iter().find(|c| c.name == "Team").unwrap().id;

    store.calendar().set_selected(team, false).await.unwrap();
    assert_eq!(
        shown(store.calendar().calendars(None).await.unwrap()),
        ["me@gmail.com", "Holidays"]
    );

    store.calendar().show_only(Some(team)).await.unwrap();
    assert_eq!(
        shown(store.calendar().calendars(None).await.unwrap()),
        ["Team"]
    );

    let unknown = store.calendar().show_only(Some(Uuid::now_v7())).await;
    assert!(unknown.is_err(), "an unknown calendar hides nothing");
    assert_eq!(
        shown(store.calendar().calendars(None).await.unwrap()),
        ["Team"]
    );

    store.calendar().show_only(None).await.unwrap();
    assert_eq!(
        shown(store.calendar().calendars(None).await.unwrap()),
        ["me@gmail.com", "Holidays", "Team"]
    );
}

#[tokio::test]
async fn an_invitation_is_found_by_uid_in_the_accounts_own_calendar() {
    let (store, account) = setup().await;
    store
        .calendar()
        .replace_calendars(
            account,
            &[calendar("me@gmail.com", true), calendar("team", false)],
        )
        .await
        .unwrap();
    for (index, calendar) in store
        .calendar()
        .calendars(None)
        .await
        .unwrap()
        .iter()
        .enumerate()
    {
        let mut row = event(&format!("e{index}"), 100, 200);
        row.extras.uid = Some("u1".into());
        store.calendar().put_event(calendar.id, &row).await.unwrap();
    }
    let count = async |account, uid, primary_only| {
        store
            .calendar()
            .events_by_uid(account, uid, primary_only)
            .await
            .unwrap()
            .len()
    };
    assert_eq!(count(account, "u1", false).await, 2);
    assert_eq!(count(account, "u1", true).await, 1);
    assert_eq!(count(account, "u2", false).await, 0);
    assert_eq!(count(Uuid::now_v7(), "u1", false).await, 0);
}
