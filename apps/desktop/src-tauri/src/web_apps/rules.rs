//! What a web app may do, decided from URLs and titles alone (no I/O, unit tested).

use tauri::webview::PermissionKind;
use tauri::Url;

/// Sign-in pages that open as popups (OAuth) and must stay inside the site's webview.
const SIGN_IN_HOSTS: [&str; 3] = [
    "accounts.google.com",
    "appleid.apple.com",
    "login.microsoftonline.com",
];

/// What a page title says is waiting: a number, or `None` for "something" (a dot).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Unread(pub Option<u32>);

/// A site address typed by the user: http(s) with a host, `https://` assumed when missing.
pub(crate) fn parse_site_url(input: &str) -> Option<Url> {
    let input = input.trim();
    if input.is_empty() || input.contains(char::is_whitespace) {
        return None;
    }
    let with_scheme = if input.contains("://") {
        input.to_owned()
    } else {
        format!("https://{input}")
    };
    let url = Url::parse(&with_scheme).ok()?;
    let web = matches!(url.scheme(), "https" | "http");
    let host = url.host_str().is_some_and(|host| !host.is_empty());
    (web && host && url.username().is_empty() && url.password().is_none()).then_some(url)
}

/// Slack and Discord put "(3) …" before the title for mentions and "* …" or "• …" for unread.
pub(crate) fn unread_from_title(title: &str) -> Option<Unread> {
    let title = title.trim_start();
    if let Some(rest) = title.strip_prefix('(') {
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        let closed = rest[digits.len()..]
            .trim_start_matches('+')
            .starts_with(')');
        if closed {
            if let Ok(count) = digits.parse::<u32>() {
                return (count > 0).then_some(Unread(Some(count)));
            }
        }
    }
    (title.starts_with('*') || title.starts_with('•')).then_some(Unread(None))
}

/// The last two labels of a host: `app.slack.com` and `files.slack.com` are both `slack.com`.
// shortcut: no public suffix list, so `a.co.uk` and `b.co.uk` count as one site; add one if it bites.
fn site_of(host: &str) -> &str {
    let host = host.trim_end_matches('.');
    match host.rmatch_indices('.').nth(1) {
        Some((at, _)) => &host[at + 1..],
        None => host,
    }
}

/// Whether `target` belongs to the same site as the web app's own address.
pub(crate) fn same_site(app: &Url, target: &Url) -> bool {
    match (app.host_str(), target.host_str()) {
        (Some(app), Some(target)) => site_of(app).eq_ignore_ascii_case(site_of(target)),
        _ => false,
    }
}

/// A Google Meet meeting (or its home page), the only meetings Orbit opens itself.
pub(crate) fn is_meet(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some(MEET_HOST)
}

pub(crate) const MEET_HOST: &str = "meet.google.com";

/// Camera, microphone and screen go to the page on screen only while it is Meet, without
/// asking twice (the OS still asks once for Orbit); anything else gets the webview's own prompt.
// shortcut: judged on the top page, not the frame asking; fine while only Meet is granted.
pub(crate) fn grants_media(kind: PermissionKind, page: &Url) -> bool {
    matches!(
        kind,
        PermissionKind::Camera | PermissionKind::Microphone | PermissionKind::DisplayCapture
    ) && is_meet(page)
}

/// What becomes of a new window (link with `target=_blank`, `window.open`).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum NewWindow {
    /// A sign-in popup (OAuth): it must stay a popup to answer its opener.
    Popup,
    /// The site itself: shown in the web app's own webview, under its navigation rules.
    Navigate,
    /// Anything else: the user's browser (or nowhere, for schemes it can't take).
    Outside,
}

pub(crate) fn new_window(app: &Url, target: &Url, app_origin: Option<&Url>) -> NewWindow {
    let web = target.scheme() == "https" || target.scheme() == "http";
    let sign_in = target
        .host_str()
        .is_some_and(|host| SIGN_IN_HOSTS.contains(&host));
    if web && sign_in && target.scheme() == "https" {
        NewWindow::Popup
    } else if web && same_site(app, target) && navigation_allowed(target, app_origin) {
        NewWindow::Navigate
    } else {
        NewWindow::Outside
    }
}

/// Where Orbit's own page is served on Windows: a site landing there would count as local.
const APP_HOSTS: [&str; 2] = ["tauri.localhost", "ipc.localhost"];

/// Navigations a remote page may make inside its webview: web pages and the frames sites build
/// themselves, never Orbit's own page (`tauri:`, its Windows host, the dev server `app_origin`).
pub(crate) fn navigation_allowed(target: &Url, app_origin: Option<&Url>) -> bool {
    let web = matches!(
        target.scheme(),
        "https" | "http" | "about" | "blob" | "data"
    );
    let orbit = target
        .host_str()
        .is_some_and(|host| APP_HOSTS.contains(&host.to_ascii_lowercase().as_str()))
        || app_origin.is_some_and(|origin| origin.origin() == target.origin());
    web && !orbit
}

/// The best icon a page links to: an Apple touch icon (large), else the first `rel="icon"`.
pub(crate) fn icon_href(html: &str) -> Option<String> {
    let mut icon = None;
    for tag in html.split('<').skip(1) {
        let tag = tag.split('>').next().unwrap_or_default();
        let is_link = tag
            .get(..4)
            .is_some_and(|name| name.eq_ignore_ascii_case("link"))
            && tag[4..].starts_with(char::is_whitespace);
        if !is_link {
            continue;
        }
        let Some(rel) = attribute(tag, "rel").map(|rel| rel.to_ascii_lowercase()) else {
            continue;
        };
        let rels: Vec<&str> = rel.split_whitespace().collect();
        let Some(href) = attribute(tag, "href") else {
            continue;
        };
        if rels.contains(&"apple-touch-icon") {
            return Some(href);
        }
        if icon.is_none() && rels.contains(&"icon") {
            icon = Some(href);
        }
    }
    icon
}

/// A quoted attribute's value in a tag's source, `&amp;` decoded.
fn attribute(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(found) = lower[from..].find(name) {
        let start = from + found;
        from = start + name.len();
        let before = lower[..start].chars().next_back();
        if !before.is_some_and(char::is_whitespace) {
            continue;
        }
        let rest = tag[from..].trim_start();
        let Some(rest) = rest.strip_prefix('=') else {
            continue;
        };
        let rest = rest.trim_start();
        let quote = rest.chars().next().filter(|c| *c == '"' || *c == '\'')?;
        let value = rest[1..].split(quote).next()?;
        return Some(value.replace("&amp;", "&"));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).expect("test URL")
    }

    #[test]
    fn site_urls_are_web_addresses_with_a_host() {
        assert_eq!(
            parse_site_url("app.slack.com/client").map(String::from),
            Some("https://app.slack.com/client".to_owned())
        );
        assert!(parse_site_url(" https://discord.com/app ").is_some());
        assert!(parse_site_url("http://intranet.local:8080").is_some());
        for bad in [
            "",
            "   ",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "tauri://localhost",
            "https://",
            "two words.com",
            "https://user:secret@example.com",
        ] {
            assert_eq!(parse_site_url(bad), None, "{bad}");
        }
    }

    #[test]
    fn titles_give_counts_or_a_dot() {
        assert_eq!(
            unread_from_title("(3) Discord | #general"),
            Some(Unread(Some(3)))
        );
        assert_eq!(unread_from_title("(99+) Slack"), Some(Unread(Some(99))));
        assert_eq!(
            unread_from_title("* general - Acme - Slack"),
            Some(Unread(None))
        );
        assert_eq!(unread_from_title("• Discord"), Some(Unread(None)));
        for quiet in [
            "Slack",
            "(0) Discord",
            "(beta) Tool",
            "(3 Discord",
            "",
            "Meeting (3)",
        ] {
            assert_eq!(unread_from_title(quiet), None, "{quiet}");
        }
    }

    #[test]
    fn sites_match_on_their_last_two_labels() {
        let slack = url("https://app.slack.com/client");
        assert!(same_site(&slack, &url("https://files.slack.com/x")));
        assert!(same_site(&slack, &url("https://SLACK.com/")));
        assert!(!same_site(&slack, &url("https://slack.com.evil.io/")));
        assert!(!same_site(&slack, &url("https://example.com/")));
        let local = url("http://localhost:3000/");
        assert!(same_site(&local, &url("http://localhost:4000/")));
    }

    #[test]
    fn only_sign_in_popups_open_as_windows() {
        let discord = url("https://discord.com/app");
        let dev = url("http://localhost:1420");
        let decide = |target: &str| new_window(&discord, &url(target), Some(&dev));
        assert_eq!(
            decide("https://accounts.google.com/o/oauth2"),
            NewWindow::Popup
        );
        assert_eq!(
            decide("http://accounts.google.com/o/oauth2"),
            NewWindow::Outside
        );
        assert_eq!(
            decide("https://discord.com/channels/1"),
            NewWindow::Navigate
        );
        assert_eq!(decide("https://cdn.discord.com/x.png"), NewWindow::Navigate);
        for outside in [
            "about:blank",
            "https://github.com/orbit",
            "mailto:a@b.c",
            "data:text/html,hi",
            "javascript:alert(1)",
        ] {
            assert_eq!(decide(outside), NewWindow::Outside, "{outside}");
        }
        let local = url("http://localhost:3000/");
        assert_eq!(
            new_window(&local, &url("http://localhost:1420/"), Some(&dev)),
            NewWindow::Outside,
            "never Orbit's own page"
        );
    }

    #[test]
    fn only_meet_on_screen_gets_camera_microphone_and_screen() {
        let meet = url("https://meet.google.com/abc-defg-hij");
        for kind in [
            PermissionKind::Camera,
            PermissionKind::Microphone,
            PermissionKind::DisplayCapture,
        ] {
            assert!(grants_media(kind, &meet));
            assert!(!grants_media(kind, &url("https://accounts.google.com/x")));
            assert!(!grants_media(
                kind,
                &url("https://meet.google.com.evil.io/")
            ));
        }
        assert!(!grants_media(PermissionKind::Geolocation, &meet));
        assert!(!grants_media(PermissionKind::Notifications, &meet));
    }

    #[test]
    fn only_google_meet_counts_as_a_meeting() {
        assert!(is_meet(&url("https://meet.google.com/abc-defg-hij")));
        assert!(is_meet(&url("https://meet.google.com/")));
        assert!(!is_meet(&url("http://meet.google.com/abc-defg-hij")));
        assert!(!is_meet(&url("https://meet.google.com.evil.io/abc")));
        assert!(!is_meet(&url("https://zoom.us/j/123")));
    }

    #[test]
    fn navigation_stays_on_the_web_and_off_orbit() {
        let dev = url("http://localhost:1420");
        assert!(navigation_allowed(
            &url("https://accounts.google.com/x"),
            Some(&dev)
        ));
        assert!(navigation_allowed(&url("about:srcdoc"), Some(&dev)));
        assert!(navigation_allowed(
            &url("http://localhost:3000/"),
            Some(&dev)
        ));
        for blocked in [
            "tauri://localhost/",
            "http://tauri.localhost/index.html",
            "https://IPC.localhost/cmd",
            "http://localhost:1420/",
            "file:///etc/hosts",
            "slack://open",
            "mailto:a@b.c",
        ] {
            assert!(!navigation_allowed(&url(blocked), Some(&dev)), "{blocked}");
        }
    }

    #[test]
    fn icons_prefer_the_apple_touch_icon() {
        let html = r#"<head><link rel="stylesheet" href="a.css">
            <LINK REL="shortcut icon" href="/favicon.ico?v=1&amp;x=2">
            <link href='/touch.png' rel='apple-touch-icon' sizes="180x180"></head>"#;
        assert_eq!(icon_href(html).as_deref(), Some("/touch.png"));
        let html = r#"<link rel="icon" type="image/png" href="/assets/icon.png"><link rel="icon" href="/b.png">"#;
        assert_eq!(icon_href(html).as_deref(), Some("/assets/icon.png"));
        assert_eq!(
            icon_href("<link rel=\"shortcut icon\" href=\"/f.ico?a=1&amp;b=2\">").as_deref(),
            Some("/f.ico?a=1&b=2")
        );
        assert_eq!(
            icon_href("<p>no icon</p><link data-rel=\"icon\" href=\"x\">"),
            None
        );
    }
}
