//! Markdown and vault files: link extraction, folder scanning and safe writes.

mod files;
mod links;

pub use files::{modified_ms, scan_markdown_files, write_atomic, ScannedFile};
pub use links::{extract_links, LinkTarget, MarkdownLink};
