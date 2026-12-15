//! CalDAV (RFC 4791) over WebDAV: finding the calendars of an account, reading events in a
//! window, writing resources with ETags. Basic auth, https only (plain http only to this
//! machine), and credentials never follow a redirect or a link to another site.

use std::collections::HashMap;
use std::time::Duration;

use quick_xml::events::{BytesStart, Event as Xml};
use quick_xml::name::ResolveResult;
use quick_xml::NsReader;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE, ETAG, LOCATION};
use reqwest::{Method, StatusCode, Url};
use time::OffsetDateTime;

use crate::CalendarError;

const TIMEOUT: Duration = Duration::from_secs(30);
const MAX_REDIRECTS: usize = 5;
const DAV: &str = "DAV:";
const CALDAV: &str = "urn:ietf:params:xml:ns:caldav";
const CALSERVER: &str = "http://calendarserver.org/ns/";
const APPLE: &str = "http://apple.com/ns/ical/";

/// iCloud's CalDAV entry point.
pub const ICLOUD: &str = "https://caldav.icloud.com/";

/// Where an account's calendars live.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Discovery {
    /// The calendar home (absolute URL).
    pub home: String,
    /// The user's own addresses (lowercase, without `mailto:`), to recognize them as a guest.
    pub addresses: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DavCalendar {
    /// Absolute URL of the collection.
    pub url: String,
    pub name: String,
    pub color: Option<String>,
    /// Changes whenever anything in the calendar changes (getctag, else sync-token).
    pub ctag: Option<String>,
    pub writable: bool,
}

/// One calendar object resource.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resource {
    /// Absolute URL.
    pub href: String,
    pub etag: Option<String>,
    pub ics: String,
}

fn is_local(url: &Url) -> bool {
    matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
}

/// An `https` URL, or `http` to this machine only (a local server, tests). A bare host
/// ("caldav.fastmail.com") is taken as https.
pub fn checked_url(text: &str) -> Result<Url, CalendarError> {
    let text = text.trim();
    let with_scheme = if text.contains("://") {
        text.to_owned()
    } else {
        format!("https://{text}")
    };
    let url =
        Url::parse(&with_scheme).map_err(|_| CalendarError::Protocol("invalid address".into()))?;
    match url.scheme() {
        "https" => Ok(url),
        "http" if is_local(&url) => Ok(url),
        _ => Err(CalendarError::Insecure),
    }
}

/// The site a host belongs to (its last two labels): iCloud serves the calendar home found on
/// `caldav.icloud.com` from `pNN-caldav.icloud.com`.
fn site(url: &Url) -> String {
    let host = url.host_str().unwrap_or_default();
    let labels: Vec<&str> = host.rsplitn(3, '.').collect();
    match labels.as_slice() {
        [top, domain, ..] => format!(
            "{domain}.{top}:{}",
            url.port_or_known_default().unwrap_or(0)
        ),
        _ => format!("{host}:{}", url.port_or_known_default().unwrap_or(0)),
    }
}

#[derive(Debug, Default, Clone)]
struct Prop {
    text: String,
    hrefs: Vec<String>,
    /// `{namespace}local` of every element inside.
    children: Vec<String>,
    /// `name` attributes inside (supported-calendar-component-set).
    names: Vec<String>,
}

#[derive(Debug, Default)]
struct DavResponse {
    href: String,
    props: HashMap<String, Prop>,
}

impl DavResponse {
    fn prop(&self, namespace: &str, local: &str) -> Option<&Prop> {
        self.props.get(&qualified(namespace, local))
    }

    fn text(&self, namespace: &str, local: &str) -> Option<String> {
        self.prop(namespace, local)
            .map(|prop| prop.text.trim().to_owned())
            .filter(|text| !text.is_empty())
    }
}

fn qualified(namespace: &str, local: &str) -> String {
    format!("{{{namespace}}}{local}")
}

fn entity(name: &str) -> Option<char> {
    match name {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        _ => None,
    }
}

/// Reading state of a multistatus document.
#[derive(Default)]
struct Parser {
    responses: Vec<DavResponse>,
    current: Option<DavResponse>,
    /// Properties of the propstat being read, kept only if its status is 200.
    found: Vec<(String, Prop)>,
    status_ok: bool,
    stack: Vec<String>,
    /// The property being read (a direct child of DAV:prop) and its depth.
    prop: Option<(String, Prop, usize)>,
    text: String,
}

impl Parser {
    fn open(&mut self, name: String, start: &BytesStart<'_>) {
        self.text.clear();
        let in_prop = self.stack.last().map(String::as_str) == Some(&qualified(DAV, "prop"));
        if let Some((_, prop, _)) = self.prop.as_mut() {
            prop.children.push(name.clone());
            for attribute in start.attributes().flatten() {
                if attribute.key.local_name().as_ref() == "name" {
                    if let Ok(value) =
                        attribute.normalized_value(quick_xml::XmlVersion::Implicit1_0)
                    {
                        prop.names.push(value.into_owned());
                    }
                }
            }
        } else if in_prop {
            self.prop = Some((name.clone(), Prop::default(), self.stack.len()));
        }
        if name == qualified(DAV, "response") {
            self.current = Some(DavResponse::default());
        } else if name == qualified(DAV, "propstat") {
            self.found.clear();
            self.status_ok = true;
        }
        self.stack.push(name);
    }

    fn close(&mut self) {
        let Some(name) = self.stack.pop() else {
            return;
        };
        let text = std::mem::take(&mut self.text);
        if let Some((_, prop, depth)) = self.prop.as_mut() {
            if name == qualified(DAV, "href") {
                prop.hrefs.push(text.trim().to_owned());
            }
            prop.text.push_str(&text);
            if *depth == self.stack.len() {
                if let Some((key, prop, _)) = self.prop.take() {
                    self.found.push((key, prop));
                }
            }
            return;
        }
        if name == qualified(DAV, "href")
            && self.stack.last().map(String::as_str) == Some(&qualified(DAV, "response"))
        {
            if let Some(response) = self.current.as_mut() {
                response.href = text.trim().to_owned();
            }
        } else if name == qualified(DAV, "status") {
            self.status_ok = text
                .split_whitespace()
                .nth(1)
                .is_some_and(|code| code.starts_with('2'));
        } else if name == qualified(DAV, "propstat") {
            if self.status_ok {
                if let Some(response) = self.current.as_mut() {
                    response.props.extend(self.found.drain(..));
                }
            }
            self.found.clear();
        } else if name == qualified(DAV, "response") {
            if let Some(response) = self.current.take() {
                self.responses.push(response);
            }
        }
    }
}

/// A WebDAV multistatus: each response's href and its properties found (status 2xx).
/// Elements are matched by namespace, whatever prefix the server picks.
fn multistatus(xml: &str) -> Result<Vec<DavResponse>, CalendarError> {
    let bad = |error: quick_xml::Error| CalendarError::Protocol(format!("WebDAV: {error}"));
    let mut reader = NsReader::from_str(xml);
    let mut parser = Parser::default();
    loop {
        let (resolved, event) = reader.read_resolved_event().map_err(bad)?;
        let namespace = match resolved {
            ResolveResult::Bound(ns) => ns.as_ref().to_owned(),
            _ => String::new(),
        };
        match event {
            Xml::Start(start) => {
                let local = start.local_name().as_ref().to_owned();
                parser.open(qualified(&namespace, &local), &start);
            }
            Xml::Empty(start) => {
                let local = start.local_name().as_ref().to_owned();
                parser.open(qualified(&namespace, &local), &start);
                parser.close();
            }
            Xml::End(_) => parser.close(),
            Xml::Text(content) => parser.text.push_str(&content.xml10_content()),
            Xml::CData(content) => parser.text.push_str(&content),
            Xml::GeneralRef(reference) => {
                if let Ok(Some(c)) = reference.resolve_char_ref() {
                    parser.text.push(c);
                } else if let Some(c) = entity(&reference) {
                    parser.text.push(c);
                }
            }
            Xml::Eof => break,
            _ => {}
        }
    }
    Ok(parser.responses)
}

fn address(href: &str) -> Option<String> {
    let href = href.trim();
    href.strip_prefix("mailto:")
        .or_else(|| href.strip_prefix("MAILTO:"))
        .map(str::to_lowercase)
}

fn propfind_body(props: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="{CALDAV}" xmlns:cs="{CALSERVER}" xmlns:a="{APPLE}"><d:prop>{props}</d:prop></d:propfind>"#
    )
}

fn utc_stamp(at: OffsetDateTime) -> String {
    let at = at.to_offset(time::UtcOffset::UTC);
    format!(
        "{:04}{:02}{:02}T{:02}{:02}{:02}Z",
        at.year(),
        u8::from(at.month()),
        at.day(),
        at.hour(),
        at.minute(),
        at.second()
    )
}

pub struct DavClient {
    http: reqwest::Client,
    username: String,
    password: String,
    /// The site the account lives on: credentials go nowhere else.
    site: String,
}

impl DavClient {
    /// A client for the account at `server` (its CalDAV address, or any URL on its site).
    pub fn new(server: &str, username: &str, password: &str) -> Result<Self, CalendarError> {
        let base = checked_url(server)?;
        Ok(DavClient {
            http: reqwest::Client::builder()
                .timeout(TIMEOUT)
                .user_agent("Orbit")
                // Redirects are followed by hand: reqwest would turn PROPFIND into GET, and
                // credentials must not leave the site.
                .redirect(reqwest::redirect::Policy::none())
                .build()?,
            username: username.to_owned(),
            password: password.to_owned(),
            site: site(&base),
        })
    }

    /// `href` resolved against `base`, refused if it leaves the account's site or https.
    fn resolve(&self, base: &Url, href: &str) -> Result<Url, CalendarError> {
        let url = base
            .join(href)
            .map_err(|_| CalendarError::Protocol(format!("invalid href {href}")))?;
        let url = checked_url(url.as_str())?;
        if site(&url) != self.site {
            return Err(CalendarError::Protocol(format!(
                "{} is outside the account's server",
                url.host_str().unwrap_or_default()
            )));
        }
        Ok(url)
    }

    async fn send(
        &self,
        method: &str,
        url: &Url,
        headers: HeaderMap,
        body: Option<String>,
    ) -> Result<reqwest::Response, CalendarError> {
        let method = Method::from_bytes(method.as_bytes())
            .map_err(|error| CalendarError::Protocol(error.to_string()))?;
        let mut current = url.clone();
        for _ in 0..=MAX_REDIRECTS {
            let mut request = self
                .http
                .request(method.clone(), current.clone())
                .basic_auth(&self.username, Some(&self.password))
                .headers(headers.clone());
            if let Some(body) = &body {
                request = request.body(body.clone());
            }
            let response = request.send().await?;
            if !response.status().is_redirection() || response.status() == StatusCode::NOT_MODIFIED
            {
                return check(response);
            }
            let location = response
                .headers()
                .get(LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| CalendarError::Protocol("redirect without location".into()))?;
            let next = current
                .join(location)
                .map_err(|_| CalendarError::Protocol("invalid redirect".into()))?;
            // Same origin only, as for the forges: Basic credentials are replayed on each hop.
            if next.origin() != current.origin() {
                return Err(CalendarError::Protocol(
                    "redirect to another server refused".into(),
                ));
            }
            current = next;
        }
        Err(CalendarError::Protocol("too many redirects".into()))
    }

    async fn propfind(
        &self,
        url: &Url,
        depth: &str,
        props: &str,
    ) -> Result<(Url, Vec<DavResponse>), CalendarError> {
        let mut headers = HeaderMap::new();
        headers.insert(
            "Depth",
            HeaderValue::from_str(depth).map_err(|e| CalendarError::Protocol(e.to_string()))?,
        );
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("application/xml; charset=utf-8"),
        );
        let response = self
            .send("PROPFIND", url, headers, Some(propfind_body(props)))
            .await?;
        let final_url = response.url().clone();
        let text = response.text().await?;
        Ok((final_url, multistatus(&text)?))
    }

    /// Finds the calendar home from the address the user gave: the address itself, its
    /// `/.well-known/caldav`, or the site root.
    pub async fn discover(&self, server: &str) -> Result<Discovery, CalendarError> {
        let base = checked_url(server)?;
        let mut candidates = vec![base.clone()];
        for path in ["/.well-known/caldav", "/"] {
            if let Ok(url) = base.join(path) {
                if !candidates.contains(&url) {
                    candidates.push(url);
                }
            }
        }
        let mut principal = None;
        let mut last_error = None;
        for candidate in candidates {
            match self
                .propfind(&candidate, "0", "<d:current-user-principal/>")
                .await
            {
                Ok((at, responses)) => {
                    let href = responses.iter().find_map(|r| {
                        r.prop(DAV, "current-user-principal")?
                            .hrefs
                            .first()
                            .cloned()
                    });
                    if let Some(href) = href {
                        principal = Some(self.resolve(&at, &href)?);
                        break;
                    }
                }
                Err(CalendarError::Unauthorized) => return Err(CalendarError::Unauthorized),
                Err(error) => last_error = Some(error),
            }
        }
        let principal = principal.ok_or_else(|| {
            last_error.unwrap_or_else(|| {
                CalendarError::Protocol("no CalDAV account at this address".into())
            })
        })?;
        let (at, responses) = self
            .propfind(
                &principal,
                "0",
                "<c:calendar-home-set/><c:calendar-user-address-set/>",
            )
            .await?;
        let home_href = responses
            .iter()
            .find_map(|r| r.prop(CALDAV, "calendar-home-set")?.hrefs.first().cloned())
            .ok_or_else(|| CalendarError::Protocol("no calendar home".into()))?;
        let home = self.resolve(&at, &home_href)?;
        let addresses = responses
            .iter()
            .filter_map(|r| r.prop(CALDAV, "calendar-user-address-set"))
            .flat_map(|prop| prop.hrefs.iter().filter_map(|href| address(href)))
            .collect();
        Ok(Discovery {
            home: home.into(),
            addresses,
        })
    }

    /// The event calendars in the home (task lists and inboxes left out).
    pub async fn calendars(&self, home: &str) -> Result<Vec<DavCalendar>, CalendarError> {
        let home = self.resolve(&checked_url(home)?, home)?;
        let (at, responses) = self
            .propfind(
                &home,
                "1",
                "<d:resourcetype/><d:displayname/><a:calendar-color/><cs:getctag/><d:sync-token/>\
                 <c:supported-calendar-component-set/><d:current-user-privilege-set/>",
            )
            .await?;
        let mut calendars = Vec::new();
        for response in responses {
            let is_calendar = response
                .prop(DAV, "resourcetype")
                .is_some_and(|prop| prop.children.contains(&qualified(CALDAV, "calendar")));
            let events = response
                .prop(CALDAV, "supported-calendar-component-set")
                .is_none_or(|prop| {
                    prop.names
                        .iter()
                        .any(|name| name.eq_ignore_ascii_case("VEVENT"))
                });
            if !is_calendar || !events {
                continue;
            }
            let writable = response
                .prop(DAV, "current-user-privilege-set")
                .is_none_or(|prop| {
                    ["write", "write-content", "all", "bind"]
                        .iter()
                        .any(|privilege| prop.children.contains(&qualified(DAV, privilege)))
                });
            let url = self.resolve(&at, &response.href)?;
            calendars.push(DavCalendar {
                name: response.text(DAV, "displayname").unwrap_or_else(|| {
                    url.path()
                        .trim_end_matches('/')
                        .rsplit('/')
                        .next()
                        .unwrap_or("Calendar")
                        .to_owned()
                }),
                // Apple writes #RRGGBBAA; the app wants #RRGGBB.
                color: response
                    .text(APPLE, "calendar-color")
                    .map(|color| color.chars().take(7).collect()),
                ctag: response
                    .text(CALSERVER, "getctag")
                    .or_else(|| response.text(DAV, "sync-token")),
                writable,
                url: url.into(),
            });
        }
        Ok(calendars)
    }

    /// The resources with events overlapping `[from, to)` (series included whole).
    pub async fn events(
        &self,
        calendar: &str,
        from: OffsetDateTime,
        to: OffsetDateTime,
    ) -> Result<Vec<Resource>, CalendarError> {
        let range = format!(
            r#"<c:time-range start="{}" end="{}"/>"#,
            utc_stamp(from),
            utc_stamp(to)
        );
        self.query(calendar, &range).await
    }

    /// The resource holding the event with this iCalendar UID, wherever it is in time.
    pub async fn find_by_uid(
        &self,
        calendar: &str,
        uid: &str,
    ) -> Result<Option<Resource>, CalendarError> {
        let filter = format!(
            r#"<c:prop-filter name="UID"><c:text-match collation="i;octet">{}</c:text-match></c:prop-filter>"#,
            quick_xml::escape::escape(uid)
        );
        // The match is "contains" (RFC 4791 §9.7.5): keep the exact one.
        Ok(self
            .query(calendar, &filter)
            .await?
            .into_iter()
            .find(|resource| crate::ical::has_uid(&resource.ics, uid)))
    }

    /// The resources whose VEVENT passes `filter` (the XML inside its `comp-filter`).
    async fn query(&self, calendar: &str, filter: &str) -> Result<Vec<Resource>, CalendarError> {
        let url = self.resolve(&checked_url(calendar)?, calendar)?;
        let body = format!(
            r#"<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="{CALDAV}"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">{filter}</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>"#
        );
        let mut headers = HeaderMap::new();
        headers.insert("Depth", HeaderValue::from_static("1"));
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("application/xml; charset=utf-8"),
        );
        let response = self.send("REPORT", &url, headers, Some(body)).await?;
        let at = response.url().clone();
        let text = response.text().await?;
        let mut resources = Vec::new();
        for response in multistatus(&text)? {
            let Some(ics) = response.text(CALDAV, "calendar-data") else {
                continue;
            };
            resources.push(Resource {
                href: self.resolve(&at, &response.href)?.into(),
                etag: response.text(DAV, "getetag"),
                ics,
            });
        }
        Ok(resources)
    }

    /// One resource as it is now, with its ETag.
    pub async fn get(&self, href: &str) -> Result<Resource, CalendarError> {
        let url = self.resolve(&checked_url(href)?, href)?;
        let response = self.send("GET", &url, HeaderMap::new(), None).await?;
        let etag = header(&response, ETAG);
        Ok(Resource {
            href: url.into(),
            etag,
            ics: response.text().await?,
        })
    }

    /// Writes a resource: only if it is still at `etag`, or only if it does not exist yet
    /// (`None`). Someone else's change in between is `Conflict`. Returns the new ETag if given.
    pub async fn put(
        &self,
        href: &str,
        ics: &str,
        etag: Option<&str>,
    ) -> Result<Option<String>, CalendarError> {
        let url = self.resolve(&checked_url(href)?, href)?;
        let mut headers = HeaderMap::new();
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("text/calendar; charset=utf-8"),
        );
        match etag {
            Some(etag) => headers.insert(
                "If-Match",
                HeaderValue::from_str(etag).map_err(|e| CalendarError::Protocol(e.to_string()))?,
            ),
            None => headers.insert("If-None-Match", HeaderValue::from_static("*")),
        };
        let response = self
            .send("PUT", &url, headers, Some(ics.to_owned()))
            .await?;
        Ok(header(&response, ETAG))
    }

    pub async fn delete(&self, href: &str, etag: Option<&str>) -> Result<(), CalendarError> {
        let url = self.resolve(&checked_url(href)?, href)?;
        let mut headers = HeaderMap::new();
        if let Some(etag) = etag {
            headers.insert(
                "If-Match",
                HeaderValue::from_str(etag).map_err(|e| CalendarError::Protocol(e.to_string()))?,
            );
        }
        self.send("DELETE", &url, headers, None).await?;
        Ok(())
    }

    /// Whether the server sends invitation answers to organizers itself (RFC 6638).
    pub async fn schedules(&self, home: &str) -> Result<bool, CalendarError> {
        let url = self.resolve(&checked_url(home)?, home)?;
        let response = self.send("OPTIONS", &url, HeaderMap::new(), None).await?;
        Ok(response
            .headers()
            .get_all("DAV")
            .iter()
            .filter_map(|value| value.to_str().ok())
            .any(|value| value.contains("calendar-auto-schedule")))
    }
}

fn header(response: &reqwest::Response, name: reqwest::header::HeaderName) -> Option<String> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
}

fn check(response: reqwest::Response) -> Result<reqwest::Response, CalendarError> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    Err(match status.as_u16() {
        401 => CalendarError::Unauthorized,
        403 => CalendarError::Forbidden,
        404 | 410 => CalendarError::NotFound,
        412 => CalendarError::Conflict,
        other => CalendarError::Protocol(format!("{other}")),
    })
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    #[test]
    fn urls_are_https_except_on_this_machine() {
        assert_eq!(
            checked_url("caldav.fastmail.com").unwrap().as_str(),
            "https://caldav.fastmail.com/"
        );
        assert!(checked_url("http://cloud.example.com/dav").is_err());
        assert!(checked_url("http://127.0.0.1:8080/dav").is_ok());
    }

    #[test]
    fn icloud_partition_hosts_share_the_site() {
        let entry = checked_url(ICLOUD).unwrap();
        let partition = checked_url("https://p52-caldav.icloud.com/123/calendars/").unwrap();
        let elsewhere = checked_url("https://icloud.com.evil.net/").unwrap();
        assert_eq!(site(&entry), site(&partition));
        assert_ne!(site(&entry), site(&elsewhere));
    }

    #[test]
    fn multistatus_matches_namespaces_not_prefixes() {
        let xml = r#"<?xml version="1.0"?>
<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
 <response><href>/cal/home/</href>
  <propstat><prop><resourcetype><collection/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat>
 </response>
 <response><href>/cal/home/work/</href>
  <propstat><prop>
   <resourcetype><collection/><C:calendar/></resourcetype>
   <displayname>Work &amp; life</displayname>
   <C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>
  </prop><status>HTTP/1.1 200 OK</status></propstat>
  <propstat><prop><x:getctag xmlns:x="http://calendarserver.org/ns/"/></prop><status>HTTP/1.1 404 Not Found</status></propstat>
 </response>
</multistatus>"#;
        let responses = multistatus(xml).unwrap();
        assert_eq!(responses.len(), 2);
        let work = &responses[1];
        assert_eq!(work.href, "/cal/home/work/");
        assert_eq!(
            work.text(DAV, "displayname").as_deref(),
            Some("Work & life")
        );
        assert!(work
            .prop(DAV, "resourcetype")
            .unwrap()
            .children
            .contains(&qualified(CALDAV, "calendar")));
        assert_eq!(
            work.prop(CALDAV, "supported-calendar-component-set")
                .unwrap()
                .names,
            ["VEVENT"]
        );
        assert!(
            work.prop(CALSERVER, "getctag").is_none(),
            "404 propstats are ignored"
        );
    }
}
