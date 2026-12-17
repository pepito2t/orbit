//! The card of a link the user sends on WhatsApp. WhatsApp leaves it to the sender's app to read
//! the page; the pages of received links are never fetched.

use std::io::Cursor;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::{ImageReader, Limits};
use orbit_whatsapp::LinkPreview;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::{Client, Url};

/// The message waits for its card at most this long, then goes without.
const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_PAGE: usize = 1024 * 1024;
const MAX_IMAGE: usize = 5 * 1024 * 1024;
const MAX_DECODED: u64 = 64 * 1024 * 1024;
const MAX_REDIRECTS: usize = 5;
const THUMBNAIL_SIDE: u32 = 320;
const THUMBNAIL_QUALITY: u8 = 70;
const MAX_TITLE: usize = 200;
const MAX_DESCRIPTION: usize = 300;

#[derive(Debug, thiserror::Error)]
enum PreviewError {
    #[error(transparent)]
    Http(#[from] reqwest::Error),
    #[error(transparent)]
    Image(#[from] image::ImageError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Task(#[from] tokio::task::JoinError),
    #[error("address not on the public internet")]
    Private,
    #[error("not the expected kind of content")]
    WrongKind,
    #[error("image too large")]
    TooLarge,
}

type Allowed = fn(IpAddr) -> bool;

/// On the public internet: a link must not make Orbit read the router or a private network.
fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, ..] = ip.octets();
            let carrier_grade_nat = a == 100 && (64..128).contains(&b);
            !(a == 0
                || ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_broadcast()
                || ip.is_multicast()
                || carrier_grade_nat)
        }
        IpAddr::V6(ip) => match ip.to_ipv4_mapped() {
            Some(mapped) => is_public(IpAddr::V4(mapped)),
            None => {
                let first = ip.segments()[0];
                let unique_local = first & 0xfe00 == 0xfc00;
                let link_local = first & 0xffc0 == 0xfe80;
                !(ip.is_loopback()
                    || ip.is_unspecified()
                    || ip.is_multicast()
                    || unique_local
                    || link_local)
            }
        },
    }
}

/// Drops the addresses `allowed` refuses at the moment of connecting, redirects included.
struct GuardedDns(Allowed);

impl Resolve for GuardedDns {
    fn resolve(&self, name: Name) -> Resolving {
        let allowed = self.0;
        Box::pin(async move {
            let found: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0))
                .await?
                .filter(|address| allowed(address.ip()))
                .collect();
            if found.is_empty() {
                return Err(PreviewError::Private.into());
            }
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

/// An address written as an IP never goes through [`GuardedDns`].
fn may_open(url: &Url, allowed: Allowed) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some_and(|host| {
            host.trim_matches(['[', ']'])
                .parse::<IpAddr>()
                .map_or(true, allowed)
        })
}

fn client(allowed: Allowed) -> Result<Client, PreviewError> {
    let redirects = reqwest::redirect::Policy::custom(move |attempt| {
        if attempt.previous().len() > MAX_REDIRECTS || !may_open(attempt.url(), allowed) {
            attempt.error(PreviewError::Private)
        } else {
            attempt.follow()
        }
    });
    Ok(Client::builder()
        .timeout(TIMEOUT)
        .redirect(redirects)
        // A proxy would resolve names itself, out of reach of the guard.
        .no_proxy()
        .dns_resolver(Arc::new(GuardedDns(allowed)))
        .user_agent("Mozilla/5.0 (compatible; LinkPreview/1.0)")
        .build()?)
}

/// The response's address after redirects and its first `limit` bytes.
async fn get(
    client: &Client,
    url: Url,
    allowed: Allowed,
    kind: &str,
    limit: usize,
) -> Result<(Url, Vec<u8>), PreviewError> {
    if !may_open(&url, allowed) {
        return Err(PreviewError::Private);
    }
    let mut response = client.get(url).send().await?.error_for_status()?;
    let expected = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with(kind));
    if !expected {
        return Err(PreviewError::WrongKind);
    }
    let mut bytes = Vec::new();
    while bytes.len() < limit {
        let Some(chunk) = response.chunk().await? else {
            break;
        };
        bytes.extend_from_slice(&chunk);
    }
    bytes.truncate(limit);
    Ok((response.url().clone(), bytes))
}

#[derive(Debug, PartialEq, Eq)]
struct Card {
    title: Option<String>,
    description: Option<String>,
    image: Option<String>,
}

fn read_card(html: &str) -> Card {
    let document = dom_query::Document::from(html);
    let meta = |names: &[&str]| {
        names.iter().find_map(|name| {
            document
                .select(&format!(r#"meta[property="{name}"], meta[name="{name}"]"#))
                .iter()
                .find_map(|tag| tag.attr("content").and_then(|text| tidy(&text)))
        })
    };
    let shorten = |text: String, most: usize| text.chars().take(most).collect::<String>();
    Card {
        title: meta(&["og:title", "twitter:title"])
            .or_else(|| tidy(&document.select("head title").text()))
            .map(|title| shorten(title, MAX_TITLE)),
        description: meta(&["og:description", "twitter:description", "description"])
            .map(|description| shorten(description, MAX_DESCRIPTION)),
        image: meta(&["og:image:secure_url", "og:image", "twitter:image"]),
    }
}

/// On one line, or `None` when blank.
fn tidy(text: &str) -> Option<String> {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

fn shrink(bytes: Vec<u8>) -> Result<String, PreviewError> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_DECODED);
    reader.limits(limits);
    let small = reader
        .decode()?
        .thumbnail(THUMBNAIL_SIDE, THUMBNAIL_SIDE)
        .to_rgb8();
    let mut jpeg = Vec::new();
    JpegEncoder::new_with_quality(&mut jpeg, THUMBNAIL_QUALITY).encode_image(&small)?;
    Ok(STANDARD.encode(jpeg))
}

async fn thumbnail(
    client: &Client,
    page: &Url,
    image: &str,
    allowed: Allowed,
) -> Result<String, PreviewError> {
    let url = page.join(image).map_err(|_| PreviewError::WrongKind)?;
    let (_, bytes) = get(client, url, allowed, "image/", MAX_IMAGE).await?;
    if bytes.len() == MAX_IMAGE {
        return Err(PreviewError::TooLarge);
    }
    tokio::task::spawn_blocking(move || shrink(bytes)).await?
}

async fn fetch(link: &str, allowed: Allowed) -> Result<Option<LinkPreview>, PreviewError> {
    let client = client(allowed)?;
    let url = Url::parse(link).map_err(|_| PreviewError::WrongKind)?;
    let (page, html) = get(&client, url, allowed, "text/html", MAX_PAGE).await?;
    // shortcut: pages not in UTF-8 show replacement characters; read the charset if it matters.
    let card = read_card(&String::from_utf8_lossy(&html));
    let Some(title) = card.title else {
        return Ok(None);
    };
    let thumbnail = match &card.image {
        // The image gets half the wait, so a slow one doesn't cost the whole card.
        Some(image) => {
            let image = thumbnail(&client, &page, image, allowed);
            match tokio::time::timeout(TIMEOUT / 2, image).await {
                Ok(Ok(thumbnail)) => Some(thumbnail),
                Ok(Err(error)) => {
                    tracing::debug!(%error, "link image not read");
                    None
                }
                Err(_) => None,
            }
        }
        None => None,
    };
    Ok(Some(LinkPreview {
        url: link.to_owned(),
        title: Some(title),
        description: card.description,
        thumbnail,
    }))
}

/// The first web address of a message, as written in it.
fn first_link(text: &str) -> Option<&str> {
    text.split_whitespace().find_map(|word| {
        let start = word.find("https://").or_else(|| word.find("http://"))?;
        let link =
            word[start..].trim_end_matches(['.', ',', ';', ':', '!', '?', ')', '"', '\'', '»']);
        Url::parse(link).ok().map(|_| link)
    })
}

/// The card of the first link in `text`; `None` without a link, or when its page can't be read
/// in time.
pub async fn of_message(text: &str) -> Option<LinkPreview> {
    let link = first_link(text)?;
    match tokio::time::timeout(TIMEOUT, fetch(link, is_public)).await {
        Ok(Ok(preview)) => preview,
        Ok(Err(error)) => {
            // The address stays out of the logs: it is part of a private message.
            let kind = match &error {
                PreviewError::Http(_) => "network",
                PreviewError::Private => "private address",
                _ => "content",
            };
            tracing::debug!(kind, "link preview not made");
            None
        }
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use axum::http::header::{CONTENT_TYPE, LOCATION};
    use axum::http::StatusCode;
    use axum::routing::get as route;
    use axum::Router;

    use super::*;

    const PAGE: &str = r#"<html><head><title>Plain</title>
        <meta property="og:title" content="Climbing &amp; more">
        <meta name="description" content="  Two
          lines "><meta property="og:image" content="/cover.png"></head><body>Hi</body></html>"#;

    async fn serve() -> String {
        let mut png = Vec::new();
        image::DynamicImage::new_rgb8(1200, 600)
            .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let app = Router::new()
            .route(
                "/page",
                route(|| async { ([(CONTENT_TYPE, "text/html; charset=utf-8")], PAGE) }),
            )
            .route(
                "/cover.png",
                route(|| async move { ([(CONTENT_TYPE, "image/png")], png) }),
            )
            .route(
                "/moved",
                route(|| async { (StatusCode::FOUND, [(LOCATION, "/page")]) }),
            )
            .route(
                "/file",
                route(|| async { ([(CONTENT_TYPE, "application/pdf")], "%PDF") }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}")
    }

    #[tokio::test]
    async fn a_page_gives_its_title_text_and_a_small_jpeg() {
        let site = serve().await;
        let link = format!("{site}/moved");
        let preview = fetch(&link, |_| true).await.unwrap().unwrap();
        assert_eq!(preview.url, link);
        assert_eq!(preview.title.as_deref(), Some("Climbing & more"));
        assert_eq!(preview.description.as_deref(), Some("Two lines"));
        let jpeg = STANDARD.decode(preview.thumbnail.unwrap()).unwrap();
        let small = image::load_from_memory(&jpeg).unwrap();
        assert_eq!((small.width(), small.height()), (320, 160));
    }

    #[tokio::test]
    async fn a_file_has_no_card_and_a_private_address_is_never_read() {
        let site = serve().await;
        assert!(matches!(
            fetch(&format!("{site}/file"), |_| true).await,
            Err(PreviewError::WrongKind)
        ));
        assert!(matches!(
            fetch(&format!("{site}/page"), is_public).await,
            Err(PreviewError::Private)
        ));
        let by_name = site.replace("127.0.0.1", "localhost");
        assert!(fetch(&format!("{by_name}/page"), is_public).await.is_err());
    }

    #[test]
    fn only_public_addresses_are_allowed() {
        for private in [
            "0.0.0.0",
            "10.0.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "192.168.1.1",
            "100.66.1.20",
            "::1",
            "::",
            "fe80::1",
            "fd00::1",
            "::ffff:192.168.1.1",
        ] {
            assert!(!is_public(private.parse().unwrap()), "{private}");
        }
        for public in ["1.1.1.1", "100.128.0.1", "2606:4700:4700::1111"] {
            assert!(is_public(public.parse().unwrap()), "{public}");
        }
    }

    #[test]
    fn the_first_link_is_found_as_written() {
        assert_eq!(
            first_link("look (https://example.org/a?b=1), or http://b.test"),
            Some("https://example.org/a?b=1")
        );
        assert_eq!(first_link("no link, example.org"), None);
        assert_eq!(first_link("https://"), None);
    }
}
