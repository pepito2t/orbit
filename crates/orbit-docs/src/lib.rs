//! Markdown and vault files: link extraction, folder scanning and safe writes.

mod attachments;
mod files;
mod links;

pub use attachments::{
    attachment_file, copy_linked_attachments, safe_attachment_name, store_attachment,
    AttachmentError, ATTACHMENTS_DIR, MAX_ATTACHMENT_BYTES,
};
pub use files::{modified_ms, scan_markdown_files, write_atomic, ScannedFile};
pub use links::{extract_links, LinkTarget, MarkdownLink};
