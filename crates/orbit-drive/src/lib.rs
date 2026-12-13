//! Google Drive API v3: recent, starred and searched files, a folder's children, the text of
//! Docs, Sheets (first sheet as CSV) and Slides, thumbnails, the storage quota, new folders and
//! resumable uploads. Orbit never changes or deletes an existing file. Endpoints are passed in,
//! so tests run against a fake server. Nothing is stored: callers ask again when they need it.

use std::time::Duration;

use serde::Deserialize;

const TIMEOUT: Duration = Duration::from_secs(20);
const PAGE_SIZE: &str = "50";
/// One screen of files is enough to browse; search narrows the rest.
pub const MAX_FILES: usize = 100;
/// Enough for a long document; the preview and the agent read no further.
pub const MAX_TEXT_BYTES: usize = 200 * 1024;
const MAX_THUMBNAIL_BYTES: usize = 1024 * 1024;
const FIELDS: &str = "id,name,mimeType,modifiedTime,owners(displayName,emailAddress),\
iconLink,thumbnailLink,webViewLink,size,starred";

pub const FOLDER: &str = "application/vnd.google-apps.folder";
pub const DOC: &str = "application/vnd.google-apps.document";
pub const SHEET: &str = "application/vnd.google-apps.spreadsheet";
pub const SLIDES: &str = "application/vnd.google-apps.presentation";

#[derive(Debug, thiserror::Error)]
pub enum DriveError {
    /// The access token expired: refresh it and retry.
    #[error("unauthorized")]
    Unauthorized,
    /// Signed in without the Drive permission: turn Drive on again.
    #[error("drive permission missing")]
    MissingScope,
    /// The Google Cloud project does not have the Drive API turned on.
    #[error("drive API disabled in the Google Cloud project")]
    ApiDisabled,
    #[error("not found")]
    NotFound,
    /// Google refuses to export files over 10 MB.
    #[error("too large to export")]
    TooLarge,
    /// The account has no room left for the upload.
    #[error("storage full")]
    StorageFull,
    #[error("network error: {0}")]
    Network(String),
    #[error("unexpected answer: {0}")]
    Protocol(String),
}

impl From<reqwest::Error> for DriveError {
    fn from(error: reqwest::Error) -> Self {
        DriveError::Network(error.to_string())
    }
}

pub struct Endpoints {
    pub api: String,
    pub upload: String,
}

impl Endpoints {
    pub fn google() -> Self {
        Endpoints {
            api: "https://www.googleapis.com/drive/v3".into(),
            upload: "https://www.googleapis.com/upload/drive/v3".into(),
        }
    }
}

/// Which files to list.
#[derive(Debug, Clone, Copy)]
pub enum Listing<'a> {
    /// Latest modified first, folders left out.
    Recent,
    Starred,
    /// Shared with the user by others, latest change first.
    Shared,
    /// By name or content.
    Search(&'a str),
    /// A folder's children, folders first.
    Folder(&'a str),
    /// A folder's subfolders only, by name: one level of the sidebar's tree.
    Subfolders(&'a str),
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Owner {
    pub display_name: Option<String>,
    pub email_address: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveFile {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    /// RFC 3339, always UTC (`…Z`) from Google.
    pub modified_time: Option<String>,
    /// Empty for files in shared drives.
    #[serde(default)]
    pub owners: Vec<Owner>,
    pub icon_link: Option<String>,
    pub thumbnail_link: Option<String>,
    pub web_view_link: Option<String>,
    /// Bytes, as a decimal string; none for folders and Google files.
    pub size: Option<String>,
    #[serde(default)]
    pub starred: bool,
}

/// How much of the account's storage is used, in bytes. No limit for unlimited plans.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Quota {
    pub used: u64,
    pub limit: Option<u64>,
}

/// Where the bytes of one upload go; Google's session URL is the credential for its chunks.
#[derive(Debug, Clone)]
pub struct UploadSession {
    url: String,
    total: u64,
}

/// What Google answered to one chunk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Chunk {
    /// More bytes are expected, from offset `next`: Google may have kept less than was sent.
    More { next: u64 },
    /// The file is created.
    Done,
}

/// Chunks of a resumable upload must be multiples of 256 KiB.
pub const UPLOAD_CHUNK_BYTES: usize = 8 * 1024 * 1024;

/// A file's text, cut at `MAX_TEXT_BYTES`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Text {
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Thumbnail {
    pub content_type: String,
    pub bytes: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Page {
    #[serde(default)]
    files: Vec<DriveFile>,
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
struct ErrorAnswer {
    error: ErrorBody,
}

#[derive(Deserialize)]
struct ErrorBody {
    #[serde(default)]
    errors: Vec<ErrorItem>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    details: Vec<ErrorItem>,
}

#[derive(Deserialize)]
struct ErrorItem {
    reason: Option<String>,
}

async fn check(response: reqwest::Response) -> Result<reqwest::Response, DriveError> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let reasons: Vec<String> = response
        .json::<ErrorAnswer>()
        .await
        .map(|answer| {
            let mut reasons: Vec<String> = answer
                .error
                .errors
                .into_iter()
                .chain(answer.error.details)
                .filter_map(|item| item.reason)
                .collect();
            reasons.extend(answer.error.status);
            reasons
        })
        .unwrap_or_default();
    let has = |reason: &str| reasons.iter().any(|known| known == reason);
    Err(match status.as_u16() {
        401 => DriveError::Unauthorized,
        // A project without the API answers PERMISSION_DENIED too: check for it first.
        403 if has("accessNotConfigured") || has("SERVICE_DISABLED") => DriveError::ApiDisabled,
        403 if has("insufficientPermissions") || has("ACCESS_TOKEN_SCOPE_INSUFFICIENT") => {
            DriveError::MissingScope
        }
        403 if has("exportSizeLimitExceeded") => DriveError::TooLarge,
        403 if has("storageQuotaExceeded") => DriveError::StorageFull,
        404 => DriveError::NotFound,
        other => DriveError::Protocol(format!("{other} {}", reasons.join(","))),
    })
}

/// Drive ids are letters, digits, `-` and `_`: anything else never reaches a query or a path.
pub fn is_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// A string literal inside `q`: backslashes and quotes escaped.
fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\\', "\\\\").replace('\'', "\\'"))
}

/// The `q` and `orderBy` of a listing.
fn query(listing: Listing) -> Result<(String, Option<&'static str>), DriveError> {
    Ok(match listing {
        Listing::Recent => (
            format!("trashed = false and mimeType != '{FOLDER}'"),
            Some("modifiedTime desc"),
        ),
        Listing::Starred => (
            "trashed = false and starred = true".into(),
            Some("folder,modifiedTime desc"),
        ),
        Listing::Shared => (
            "trashed = false and sharedWithMe = true".into(),
            Some("modifiedTime desc"),
        ),
        Listing::Search(text) => {
            let text = literal(text.trim());
            // No sort is requested: content matches come in Drive's own relevance order.
            (
                format!("trashed = false and (name contains {text} or fullText contains {text})"),
                None,
            )
        }
        Listing::Folder(id) => {
            if !is_id(id) {
                return Err(DriveError::NotFound);
            }
            (
                format!("trashed = false and '{id}' in parents"),
                Some("folder,name_natural"),
            )
        }
        Listing::Subfolders(id) => {
            if !is_id(id) {
                return Err(DriveError::NotFound);
            }
            (
                format!("trashed = false and '{id}' in parents and mimeType = '{FOLDER}'"),
                Some("name_natural"),
            )
        }
    })
}

/// How a file becomes text: Google files are exported, plain text is downloaded.
fn text_route(file: &DriveFile) -> Option<Option<&'static str>> {
    match file.mime_type.as_str() {
        DOC | SLIDES => Some(Some("text/plain")),
        // Only the first sheet: Drive's CSV export has no way to pick another.
        SHEET => Some(Some("text/csv")),
        "application/json" => Some(None),
        other if other.starts_with("text/") => Some(None),
        _ => None,
    }
}

/// Valid UTF-8 up to `bytes`; a character cut in two by the size cap is dropped.
fn decode(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_owned(),
        Err(error) if error.error_len().is_none() => {
            String::from_utf8_lossy(&bytes[..error.valid_up_to()]).into_owned()
        }
        Err(_) => String::from_utf8_lossy(bytes).into_owned(),
    }
}

/// Reads at most `limit` bytes of the body; `true` when there was more.
/// "bytes=0-1048575" → 1048576, the first byte Google has not kept.
fn next_offset(range: &str) -> Option<u64> {
    let last = range.strip_prefix("bytes=")?.split_once('-')?.1;
    last.trim().parse::<u64>().ok()?.checked_add(1)
}

async fn read_capped(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<(Vec<u8>, bool), DriveError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        let room = limit - bytes.len();
        if chunk.len() > room {
            bytes.extend_from_slice(&chunk[..room]);
            return Ok((bytes, true));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok((bytes, false))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct About {
    storage_quota: StorageQuota,
}

#[derive(Deserialize)]
struct StorageQuota {
    /// Decimal strings, as Google sends 64-bit numbers.
    limit: Option<String>,
    usage: Option<String>,
}

pub struct DriveClient {
    api: String,
    upload: String,
    http: reqwest::Client,
}

impl DriveClient {
    pub fn new(endpoints: &Endpoints) -> Result<Self, DriveError> {
        Ok(DriveClient {
            api: endpoints.api.trim_end_matches('/').to_owned(),
            upload: endpoints.upload.trim_end_matches('/').to_owned(),
            http: reqwest::Client::builder().timeout(TIMEOUT).build()?,
        })
    }

    /// Up to `MAX_FILES` files, following pages until then.
    pub async fn files(
        &self,
        token: &str,
        listing: Listing<'_>,
    ) -> Result<Vec<DriveFile>, DriveError> {
        let (q, order) = query(listing)?;
        let fields = format!("nextPageToken,files({FIELDS})");
        let mut files = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let mut request = self
                .http
                .get(format!("{}/files", self.api))
                .bearer_auth(token)
                .query(&[
                    ("q", q.as_str()),
                    ("fields", fields.as_str()),
                    ("pageSize", PAGE_SIZE),
                    ("supportsAllDrives", "true"),
                    ("includeItemsFromAllDrives", "true"),
                ]);
            if let Some(order) = order {
                request = request.query(&[("orderBy", order)]);
            }
            if let Some(next) = &page_token {
                request = request.query(&[("pageToken", next)]);
            }
            let page: Page = check(request.send().await?)
                .await?
                .json()
                .await
                .map_err(|error| DriveError::Protocol(error.to_string()))?;
            files.extend(page.files);
            match page.next_page_token {
                Some(next) if files.len() < MAX_FILES => page_token = Some(next),
                _ => {
                    files.truncate(MAX_FILES);
                    return Ok(files);
                }
            }
        }
    }

    pub async fn file(&self, token: &str, id: &str) -> Result<DriveFile, DriveError> {
        if !is_id(id) {
            return Err(DriveError::NotFound);
        }
        check(
            self.http
                .get(format!("{}/files/{id}", self.api))
                .bearer_auth(token)
                .query(&[("fields", FIELDS), ("supportsAllDrives", "true")])
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| DriveError::Protocol(error.to_string()))
    }

    pub async fn quota(&self, token: &str) -> Result<Quota, DriveError> {
        let about: About = check(
            self.http
                .get(format!("{}/about", self.api))
                .bearer_auth(token)
                .query(&[("fields", "storageQuota(limit,usage)")])
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| DriveError::Protocol(error.to_string()))?;
        let bytes = |text: Option<String>| text.and_then(|text| text.parse::<u64>().ok());
        Ok(Quota {
            used: bytes(about.storage_quota.usage).unwrap_or_default(),
            // Google sends no limit, or 0, for unlimited plans.
            limit: bytes(about.storage_quota.limit).filter(|limit| *limit > 0),
        })
    }

    /// A new folder in `parent` (a folder id, or `root`).
    pub async fn create_folder(
        &self,
        token: &str,
        parent: &str,
        name: &str,
    ) -> Result<DriveFile, DriveError> {
        if !is_id(parent) {
            return Err(DriveError::NotFound);
        }
        check(
            self.http
                .post(format!("{}/files", self.api))
                .bearer_auth(token)
                .query(&[("fields", FIELDS), ("supportsAllDrives", "true")])
                .json(&serde_json::json!({ "name": name, "mimeType": FOLDER, "parents": [parent] }))
                .send()
                .await?,
        )
        .await?
        .json()
        .await
        .map_err(|error| DriveError::Protocol(error.to_string()))
    }

    /// Opens a resumable upload of `total` bytes into `parent`; Drive guesses the type from the name.
    pub async fn start_upload(
        &self,
        token: &str,
        parent: &str,
        name: &str,
        total: u64,
    ) -> Result<UploadSession, DriveError> {
        if !is_id(parent) {
            return Err(DriveError::NotFound);
        }
        let response = check(
            self.http
                .post(format!("{}/files", self.upload))
                .bearer_auth(token)
                .query(&[
                    ("uploadType", "resumable"),
                    ("fields", FIELDS),
                    ("supportsAllDrives", "true"),
                ])
                .header("X-Upload-Content-Length", total)
                .json(&serde_json::json!({ "name": name, "parents": [parent] }))
                .send()
                .await?,
        )
        .await?;
        let url = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .ok_or_else(|| DriveError::Protocol("no upload session".into()))?
            .to_owned();
        Ok(UploadSession { url, total })
    }

    /// Sends `bytes`, which start at `offset` of the file. The last chunk (or an empty file's
    /// only one) completes the upload.
    pub async fn upload_chunk(
        &self,
        session: &UploadSession,
        offset: u64,
        bytes: Vec<u8>,
    ) -> Result<Chunk, DriveError> {
        let end = offset + bytes.len() as u64;
        let range = if session.total == 0 {
            "bytes */0".to_owned()
        } else {
            format!("bytes {offset}-{}/{}", end - 1, session.total)
        };
        let response = self
            .http
            .put(&session.url)
            .header(reqwest::header::CONTENT_RANGE, range)
            .body(bytes)
            .send()
            .await?;
        // 308 "Resume Incomplete" is how Google asks for the next chunk.
        if response.status().as_u16() == 308 {
            let next = response
                .headers()
                .get(reqwest::header::RANGE)
                .and_then(|value| value.to_str().ok())
                .map_or(Some(0), next_offset)
                .ok_or_else(|| DriveError::Protocol("unreadable upload range".into()))?;
            return Ok(Chunk::More { next });
        }
        check(response).await?;
        Ok(Chunk::Done)
    }

    /// The file's text, or `None` for a kind that has none (PDF, image, folder…).
    pub async fn text(&self, token: &str, file: &DriveFile) -> Result<Option<Text>, DriveError> {
        let Some(route) = text_route(file) else {
            return Ok(None);
        };
        if !is_id(&file.id) {
            return Err(DriveError::NotFound);
        }
        let request = match route {
            Some(export) => self
                .http
                .get(format!("{}/files/{}/export", self.api, file.id))
                .query(&[("mimeType", export)]),
            None => self
                .http
                .get(format!("{}/files/{}", self.api, file.id))
                .query(&[("alt", "media"), ("supportsAllDrives", "true")]),
        };
        let response = check(request.bearer_auth(token).send().await?).await?;
        let (bytes, truncated) = read_capped(response, MAX_TEXT_BYTES).await?;
        if bytes.contains(&0) {
            return Ok(None);
        }
        Ok(Some(Text {
            text: decode(&bytes),
            truncated,
        }))
    }

    /// The file's thumbnail, if Drive has one. Thumbnails of private files need the token, so it
    /// only goes to Google's image host or the API's own.
    pub async fn thumbnail(
        &self,
        token: &str,
        file: &DriveFile,
    ) -> Result<Option<Thumbnail>, DriveError> {
        let Some(link) = &file.thumbnail_link else {
            return Ok(None);
        };
        let url =
            reqwest::Url::parse(link).map_err(|error| DriveError::Protocol(error.to_string()))?;
        let api_host = reqwest::Url::parse(&self.api)
            .ok()
            .and_then(|api| api.host_str().map(str::to_owned));
        let trusted = match url.host_str() {
            Some(host) => {
                url.scheme() == "https" && host.ends_with(".googleusercontent.com")
                    || Some(host) == api_host.as_deref()
            }
            None => false,
        };
        if !trusted {
            return Ok(None);
        }
        let response = check(self.http.get(url).bearer_auth(token).send().await?).await?;
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        if !content_type.starts_with("image/") {
            return Ok(None);
        }
        let (bytes, truncated) = read_capped(response, MAX_THUMBNAIL_BYTES).await?;
        Ok((!truncated).then_some(Thumbnail {
            content_type,
            bytes,
        }))
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    #[test]
    fn search_text_cannot_break_out_of_its_quotes() {
        let (q, order) = query(Listing::Search(r"it's a \ test")).unwrap();
        assert_eq!(
            q,
            r"trashed = false and (name contains 'it\'s a \\ test' or fullText contains 'it\'s a \\ test')"
        );
        assert!(order.is_none(), "fullText queries cannot be sorted");
    }

    #[test]
    fn folder_ids_are_checked_before_they_reach_the_query() {
        assert!(query(Listing::Folder("1AbC-d_9")).is_ok());
        assert!(matches!(
            query(Listing::Folder("x' or trashed = true or '")),
            Err(DriveError::NotFound)
        ));
        assert!(!is_id(""));
        assert!(!is_id("../files"));
    }

    #[test]
    fn a_character_cut_by_the_cap_is_dropped() {
        let text = "café";
        let bytes = &text.as_bytes()[..text.len() - 1];
        assert_eq!(decode(bytes), "caf");
        assert_eq!(decode("ok".as_bytes()), "ok");
    }
}
