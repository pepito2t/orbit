#![allow(clippy::unwrap_used)] // Test helpers are not `#[test]` fns, so clippy.toml does not exempt them.

use orbit_store::snapshots::apply_doc_changes;

fn text_of(snapshot: &[u8]) -> String {
    let doc = loro::LoroDoc::new();
    doc.import(snapshot).unwrap();
    doc.get_text("text").to_string()
}

#[test]
fn an_editor_update_is_applied_on_top_of_the_stored_doc() {
    let doc = loro::LoroDoc::new();
    doc.get_text("text").insert(0, "Plan").unwrap();
    let stored = doc.export(loro::ExportMode::Snapshot).unwrap();
    let saved = doc.oplog_vv();
    doc.get_text("text").insert(4, " de lancement").unwrap();
    let update = doc.export(loro::ExportMode::updates(&saved)).unwrap();

    let applied = apply_doc_changes(Some(&stored), update.clone()).unwrap();
    assert_eq!(text_of(&applied), "Plan de lancement");
    assert!(
        apply_doc_changes(None, update).is_err(),
        "an update without the history it builds on is refused"
    );
    let full = doc.export(loro::ExportMode::Snapshot).unwrap();
    assert_eq!(
        apply_doc_changes(Some(&stored), full.clone()).unwrap(),
        full
    );
}
