//! Markdown and vault files: link extraction, folder scanning and safe writes.

mod attachments;
mod files;
mod html;
mod links;
mod notes;
mod trash;

pub use attachments::{
    attachment_file, copy_linked_attachments, safe_attachment_name, store_attachment,
    store_attachment_bytes, AttachmentError, ATTACHMENTS_DIR, MAX_ATTACHMENT_BYTES,
};
pub use files::{
    is_evicted, looks_unavailable, modified_ms, resolve_inside, scan_files, scan_readable_files,
    skips_folder, write_atomic, write_inside, ScannedFile,
};
pub use html::{html_to_markdown, markdown_link, HtmlNote};
pub use links::{extract_links, LinkTarget, MarkdownLink};
pub use notes::{
    free_note_name, note_file_name, note_id, note_text, note_version, same_file,
    split_front_matter, write_new_note, WrittenNote, NOTE_ID_KEY,
};
pub use trash::{delete_trashed, move_to_trash, TRASH_DIR};
