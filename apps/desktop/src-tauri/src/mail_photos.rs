//! Senders' photos in Mail: Gravatar, cached on disk, off with `mail.senderPhotos` (ADR 0044).

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use tauri::{AppHandle, Manager, State};
use tokio::sync::Semaphore;

use crate::error::CommandError;
use crate::settings_file::{sender_photos_on, SettingsFile};

/// A photo, or the knowledge that there is none, is asked for again after this.
const MAX_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_BYTES: usize = 512 * 1024;
const MAX_BATCH: usize = 200;
const CONCURRENT_FETCHES: usize = 4;

#[derive(Debug, thiserror::Error)]
pub enum PhotoError {
    #[error("photo request failed: {0}")]
    Http(#[from] reqwest::Error),
    #[error("photo request answered {0}")]
    Status(u16),
    #[error("photo larger than {MAX_BYTES} bytes")]
    TooLarge,
}

/// Gets one image over the network; `Ok(None)` when the service has none.
pub(crate) trait PhotoFetcher: Send + Sync {
    fn fetch(&self, url: &str) -> impl Future<Output = Result<Option<Vec<u8>>, PhotoError>> + Send;
}

struct HttpFetcher(reqwest::Client);

impl PhotoFetcher for HttpFetcher {
    async fn fetch(&self, url: &str) -> Result<Option<Vec<u8>>, PhotoError> {
        let response = self.0.get(url).send().await?;
        let status = response.status();
        if status == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !status.is_success() {
            return Err(PhotoError::Status(status.as_u16()));
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_BYTES as u64)
        {
            return Err(PhotoError::TooLarge);
        }
        let bytes = response.bytes().await?;
        if bytes.len() > MAX_BYTES {
            return Err(PhotoError::TooLarge);
        }
        Ok(Some(bytes.to_vec()))
    }
}

/// Throttles fetches and lets one lookup per address run at a time.
pub(crate) struct Lookups {
    fetches: Semaphore,
    // shortcut: one small entry per address ever looked up stays here until Orbit quits.
    per_address: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl Default for Lookups {
    fn default() -> Self {
        Self {
            fetches: Semaphore::new(CONCURRENT_FETCHES),
            per_address: Mutex::new(HashMap::new()),
        }
    }
}

impl Lookups {
    fn lock_for(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        match self.per_address.lock() {
            Ok(mut map) => map.entry(key.to_owned()).or_default().clone(),
            Err(_) => Arc::default(),
        }
    }
}

#[derive(Default)]
pub struct MailPhotos {
    lookups: Lookups,
    http: OnceLock<HttpFetcher>,
}

impl MailPhotos {
    fn fetcher(&self) -> Result<&HttpFetcher, CommandError> {
        if let Some(fetcher) = self.http.get() {
            return Ok(fetcher);
        }
        let client = reqwest::Client::builder()
            .timeout(TIMEOUT)
            .build()
            .map_err(CommandError::internal)?;
        Ok(self.http.get_or_init(|| HttpFetcher(client)))
    }
}

fn normalize(email: &str) -> Option<String> {
    let email = email.trim().to_lowercase();
    email.contains('@').then_some(email)
}

fn sha256_hex(text: &str) -> String {
    aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, text.as_bytes())
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// `d=404` makes Gravatar answer 404 rather than a generated picture.
fn gravatar_url(hash: &str) -> String {
    format!("https://gravatar.com/avatar/{hash}?s=128&d=404")
}

fn mime_of(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(b"\x89PNG") {
        "image/png"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "image/jpeg"
    }
}

fn data_url(bytes: &[u8]) -> String {
    format!("data:{};base64,{}", mime_of(bytes), STANDARD.encode(bytes))
}

async fn fresh(path: &Path, now: SystemTime) -> bool {
    match tokio::fs::metadata(path)
        .await
        .and_then(|meta| meta.modified())
    {
        Ok(modified) => modified + MAX_AGE > now,
        Err(_) => false,
    }
}

async fn keep(path: &Path, bytes: &[u8], stale: &Path) {
    let written = match path.parent() {
        Some(dir) => match tokio::fs::create_dir_all(dir).await {
            Ok(()) => tokio::fs::write(path, bytes).await,
            Err(error) => Err(error),
        },
        None => Ok(()),
    };
    if let Err(error) = written {
        tracing::warn!(%error, "cannot cache a sender photo");
    }
    if let Err(error) = tokio::fs::remove_file(stale).await {
        if error.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!(%error, "cannot clear a cached sender photo");
        }
    }
}

/// One sender's photo as a `data:` URL: from the cache in `dir`, else from Gravatar.
async fn photo<F: PhotoFetcher>(
    dir: &Path,
    lookups: &Lookups,
    fetcher: &F,
    email: &str,
    gravatar: bool,
    now: SystemTime,
) -> Option<String> {
    let email = normalize(email)?;
    if !gravatar {
        return None;
    }
    let hash = sha256_hex(&email);
    // A second lookup of the same address waits here, then finds the first one's answer cached.
    let lock = lookups.lock_for(&hash);
    let _one_at_a_time = lock.lock().await;
    let image: PathBuf = dir.join(format!("{hash}.img"));
    let none = dir.join(format!("{hash}.none"));
    if fresh(&image, now).await {
        if let Ok(bytes) = tokio::fs::read(&image).await {
            return Some(data_url(&bytes));
        }
    }
    if fresh(&none, now).await {
        return None;
    }
    let _permit = lookups.fetches.acquire().await.ok()?;
    match fetcher.fetch(&gravatar_url(&hash)).await {
        Ok(Some(bytes)) => {
            keep(&image, &bytes, &none).await;
            Some(data_url(&bytes))
        }
        Ok(None) => {
            keep(&none, b"", &image).await;
            None
        }
        Err(error) => {
            tracing::warn!(%error, "cannot fetch a sender photo");
            tokio::fs::read(&image)
                .await
                .ok()
                .map(|bytes| data_url(&bytes))
        }
    }
}

async fn photos<F: PhotoFetcher>(
    dir: &Path,
    lookups: &Lookups,
    fetcher: &F,
    emails: &[String],
    gravatar: bool,
    now: SystemTime,
) -> Vec<Option<String>> {
    futures::future::join_all(
        emails
            .iter()
            .map(|email| photo(dir, lookups, fetcher, email, gravatar, now)),
    )
    .await
}

/// The photos of `emails`, in the same order; `null` where there is none (initials then).
#[tauri::command]
#[specta::specta]
pub async fn mail_sender_photos(
    app: AppHandle,
    state: State<'_, MailPhotos>,
    settings: State<'_, Arc<SettingsFile>>,
    emails: Vec<String>,
) -> Result<Vec<Option<String>>, CommandError> {
    if emails.len() > MAX_BATCH {
        return Err(CommandError::invalid("Too many addresses at once."));
    }
    let gravatar = sender_photos_on(&settings.value());
    if !gravatar {
        return Ok(vec![None; emails.len()]);
    }
    let dir = app
        .path()
        .app_cache_dir()
        .map(|dir| dir.join("mail-photos"))
        .map_err(CommandError::internal)?;
    let fetcher = state.fetcher()?;
    Ok(photos(
        &dir,
        &state.lookups,
        fetcher,
        &emails,
        gravatar,
        SystemTime::now(),
    )
    .await)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    const PNG: &[u8] = b"\x89PNG fake";

    /// Gravatar as the tests script it, counting what was asked.
    struct Fake {
        answer: fn() -> Result<Option<Vec<u8>>, PhotoError>,
        calls: AtomicUsize,
        urls: Mutex<Vec<String>>,
    }

    impl Fake {
        fn new(answer: fn() -> Result<Option<Vec<u8>>, PhotoError>) -> Self {
            Self {
                answer,
                calls: AtomicUsize::new(0),
                urls: Mutex::new(Vec::new()),
            }
        }

        fn calls(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    impl PhotoFetcher for Fake {
        async fn fetch(&self, url: &str) -> Result<Option<Vec<u8>>, PhotoError> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            if let Ok(mut urls) = self.urls.lock() {
                urls.push(url.to_owned());
            }
            (self.answer)()
        }
    }

    fn found() -> Result<Option<Vec<u8>>, PhotoError> {
        Ok(Some(PNG.to_vec()))
    }

    fn missing() -> Result<Option<Vec<u8>>, PhotoError> {
        Ok(None)
    }

    fn failing() -> Result<Option<Vec<u8>>, PhotoError> {
        Err(PhotoError::Status(500))
    }

    fn temp_dir() -> PathBuf {
        std::env::temp_dir().join(format!("orbit-mail-photos-{}", uuid::Uuid::now_v7()))
    }

    fn later(days: u64) -> SystemTime {
        SystemTime::now() + Duration::from_secs(days * 24 * 60 * 60)
    }

    #[test]
    fn the_url_hashes_the_trimmed_lowercase_address_with_sha256() {
        let email = normalize("  MyEmailAddress@example.com ").unwrap();
        assert_eq!(email, "myemailaddress@example.com");
        assert_eq!(
            gravatar_url("ba78"),
            "https://gravatar.com/avatar/ba78?s=128&d=404"
        );
        assert_eq!(
            sha256_hex("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(normalize("not an address"), None);
    }

    #[test]
    fn a_data_url_names_the_image_type() {
        assert!(data_url(PNG).starts_with("data:image/png;base64,"));
        assert!(data_url(b"\xff\xd8\xff").starts_with("data:image/jpeg;base64,"));
    }

    #[tokio::test]
    async fn a_found_photo_is_cached_and_not_fetched_again() {
        let dir = temp_dir();
        let lookups = Lookups::default();
        let fake = Fake::new(found);
        let first = photo(
            &dir,
            &lookups,
            &fake,
            "Ana@Example.com",
            true,
            SystemTime::now(),
        )
        .await;
        let again = photo(
            &dir,
            &lookups,
            &fake,
            "ana@example.com",
            true,
            SystemTime::now(),
        )
        .await;
        assert_eq!(first, Some(data_url(PNG)));
        assert_eq!(again, first);
        assert_eq!(fake.calls(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn no_photo_is_remembered_for_a_week_then_asked_again() {
        let dir = temp_dir();
        let lookups = Lookups::default();
        let fake = Fake::new(missing);
        let email = "nobody@example.com";
        assert_eq!(
            photo(&dir, &lookups, &fake, email, true, SystemTime::now()).await,
            None
        );
        assert_eq!(
            photo(&dir, &lookups, &fake, email, true, later(6)).await,
            None
        );
        assert_eq!(fake.calls(), 1);
        assert_eq!(
            photo(&dir, &lookups, &fake, email, true, later(8)).await,
            None
        );
        assert_eq!(fake.calls(), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_failed_fetch_is_not_cached_and_keeps_an_older_photo() {
        let dir = temp_dir();
        let lookups = Lookups::default();
        let email = "ana@example.com";
        let failing_fake = Fake::new(failing);
        assert_eq!(
            photo(
                &dir,
                &lookups,
                &failing_fake,
                email,
                true,
                SystemTime::now()
            )
            .await,
            None
        );
        assert_eq!(
            photo(
                &dir,
                &lookups,
                &failing_fake,
                email,
                true,
                SystemTime::now()
            )
            .await,
            None
        );
        assert_eq!(failing_fake.calls(), 2);
        photo(
            &dir,
            &lookups,
            &Fake::new(found),
            email,
            true,
            SystemTime::now(),
        )
        .await;
        let stale = photo(&dir, &lookups, &failing_fake, email, true, later(8)).await;
        assert_eq!(stale, Some(data_url(PNG)));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn with_the_setting_off_nothing_is_fetched() {
        let dir = temp_dir();
        let fake = Fake::new(found);
        let emails = vec!["ana@example.com".to_owned(), "bo@example.com".to_owned()];
        let got = photos(
            &dir,
            &Lookups::default(),
            &fake,
            &emails,
            false,
            SystemTime::now(),
        )
        .await;
        assert_eq!(got, vec![None, None]);
        assert_eq!(fake.calls(), 0);
        assert!(!dir.exists());
    }

    #[tokio::test]
    async fn a_batch_keeps_its_order_and_asks_once_per_address() {
        let dir = temp_dir();
        let fake = Fake::new(found);
        let emails = vec![
            "ana@example.com".to_owned(),
            "".to_owned(),
            "ANA@example.com".to_owned(),
        ];
        let got = photos(
            &dir,
            &Lookups::default(),
            &fake,
            &emails,
            true,
            SystemTime::now(),
        )
        .await;
        assert_eq!(got, vec![Some(data_url(PNG)), None, Some(data_url(PNG))]);
        assert_eq!(fake.calls(), 1);
        let urls = fake
            .urls
            .lock()
            .map(|urls| urls.clone())
            .unwrap_or_default();
        assert_eq!(urls, vec![gravatar_url(&sha256_hex("ana@example.com"))]);
        let _ = std::fs::remove_dir_all(dir);
    }
}
