mod about;
mod account;
mod agent;
mod agent_files;
mod app_icon;
#[cfg(target_os = "macos")]
mod app_menu;
mod apple_notes;
mod attachments;
mod calendar;
mod changes;
mod code;
mod commands;
mod device_flow;
mod digest;
mod doc_files;
mod docs;
mod drive;
mod drop;
mod error;
mod event_notices;
mod forge;
mod forge_actions;
mod forge_cli;
mod forge_detail;
mod forge_pipelines;
mod forge_repo_items;
mod forge_token;
mod git;
mod google;
mod indexer;
mod link_preview;
mod links;
mod logs;
mod mail;
mod mail_photos;
mod media_cache;
mod meeting_notes;
mod meetings;
mod microsoft;
mod note_properties;
mod note_trash;
mod note_tree;
mod notes;
mod notifications;
mod oauth;
mod orchestrator;
mod plain_files;
mod providers;
mod quit;
mod received_files;
mod remote_folders;
mod search;
mod settings_file;
mod storage;
mod sync;
mod telegram;
mod tray;
mod trello;
mod vaults;
mod voice_note;
mod whatsapp;
mod windows;

use std::sync::Arc;

use anyhow::Context;
use orbit_store::Store;
use tauri::Manager;
use tauri_specta::{collect_commands, Builder};
use tracing_subscriber::EnvFilter;

fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            commands::startup_error,
            drop::dropped_files,
            drop::pick_files,
            drop::pick_photos,
            about::contributors,
            windows::open_agent_window,
            windows::close_agent_window,
            agent::ai_providers,
            agent::ai_models,
            agent::save_ai_provider,
            agent::remove_ai_provider,
            agent::agent_skills,
            agent::save_agent_skills,
            agent::agent_chat,
            agent::set_agent_chat_fast,
            agent::start_agent_chat,
            agent::send_agent_message,
            agent::answer_agent_call,
            agent::cancel_agent,
            agent::delete_agent_chat,
            agent::agent_message_counts,
            agent::regenerate_agent_message,
            agent::branch_agent_chat,
            code::code_agents,
            code::choose_code_agent_path,
            code::clear_code_agent_path,
            code::start_code_session,
            code::send_code_message,
            code::code_session,
            code::code_children,
            code::answer_code_call,
            code::stop_code_session,
            code::delete_code_session,
            commands::app_info,
            logs::open_log_folder,
            commands::list_blocks,
            commands::search_blocks,
            commands::get_block,
            commands::create_block,
            commands::rename_block,
            commands::block_summaries,
            commands::list_task_summaries,
            commands::set_task_status,
            commands::set_task_priority,
            commands::set_task_due,
            commands::set_task_reminder,
            commands::set_task_assignees,
            commands::set_favorite,
            commands::list_favorites,
            commands::list_tags,
            commands::create_tag,
            commands::set_block_tags,
            commands::home_feed,
            commands::mark_read,
            commands::set_archived,
            docs::get_doc,
            docs::reveal_doc_source,
            docs::save_doc,
            docs::docs_to_render,
            docs::save_render,
            docs::keep_orbit_version,
            docs::list_backlinks,
            docs::export_markdown,
            docs::import_markdown,
            doc_files::attach_doc_file,
            doc_files::paste_doc_file,
            doc_files::doc_file_data,
            doc_files::reveal_doc_file,
            vaults::list_vaults,
            vaults::vault_trees,
            vaults::add_vault,
            vaults::remove_vault,
            vaults::vault_watching,
            vaults::set_vault_watching,
            vaults::reveal_vault,
            remote_folders::test_remote_folder,
            remote_folders::add_remote_folder,
            remote_folders::remote_folders,
            remote_folders::remove_remote_folder,
            note_tree::create_note_folder,
            note_tree::create_note_in_folder,
            note_tree::rename_note_entry,
            note_tree::move_note_entry,
            note_tree::trash_note_entry,
            plain_files::read_plain_file,
            plain_files::write_plain_file,
            plain_files::create_plain_file,
            note_properties::note_rows,
            note_properties::set_note_properties,
            note_properties::create_note_with_properties,
            notes::notes_folder,
            notes::move_notes_folder,
            notes::notes_folder_available,
            notes::notes_folder_removed,
            notes::retry_notes_folder,
            notes::confirm_notes_deleted,
            search::search,
            notifications::notification_settings,
            notifications::set_notification_settings,
            notifications::set_locale,
            settings_file::read_settings,
            settings_file::write_settings,
            settings_file::write_setting,
            settings_file::open_settings_file,
            settings_file::import_settings,
            storage::storage_usage,
            storage::clear_cache,
            storage::export_data,
            apple_notes::import_apple_notes,
            apple_notes::cancel_apple_notes_import,
            tray::set_tray_attention,
            windows::set_glass,
            notifications::send_test_notification,
            notifications::set_utc_offset,
            notifications::post_notification,
            notifications::badges::badge_counts,
            digest::mail_digest,
            mail::mail_accounts,
            mail::add_mail_account,
            mail::remove_mail_account,
            mail::sync_mail_now,
            mail::mail_threads,
            mail_photos::mail_sender_photos,
            mail::mail_unread_counts,
            mail::mail_held_counts,
            mail::mail_thread,
            mail::load_mail_bodies,
            mail::open_mail_thread,
            mail::attachments::download_mail_attachment,
            mail::attachments::open_mail_attachment,
            mail::attachments::preview_mail_attachment,
            mail::attachments::forward_mail_files,
            mail::older::load_older_mail,
            mail::search::search_mail,
            mail::search::search_mail_server,
            mail::unsubscribe::unsubscribe_mail,
            mail::invites::mail_invite,
            mail::invites::answer_mail_invite,
            mail::archive_mail_thread,
            mail::set_sender_category,
            mail::clear_sender_category,
            mail::rules::mail_rules,
            mail::rules::save_mail_rule,
            mail::rules::delete_mail_rule,
            mail::rules::order_mail_rules,
            mail::rules::count_mail_rule_matches,
            mail::rules::apply_mail_rule,
            mail::send_mail,
            mail::drafts::save_mail_draft,
            mail::drafts::mail_draft,
            mail::drafts::discard_mail_draft,
            mail::drafts::mail_contacts,
            mail::outbox::queue_mail,
            mail::outbox::unsend_mail,
            mail::outbox::scheduled_mail,
            mail::outbox::send_scheduled_now,
            mail::outbox::scheduled_mail_files,
            mail::star_mail_thread,
            mail::trash_mail_thread,
            mail::untrash_mail_thread,
            mail::mail_folders,
            mail::move_mail_thread,
            mail::set_mail_thread_seen,
            mail::snooze_mail_thread,
            mail::credentials::google_client_settings,
            mail::credentials::set_google_client,
            mail::credentials::connect_google,
            mail::credentials::turn_on_drive,
            mail::credentials::microsoft_client_settings,
            mail::credentials::set_microsoft_client,
            mail::credentials::connect_microsoft,
            drive::drive_accounts,
            drive::drive_files,
            drive::drive_preview,
            drive::turn_off_drive,
            drive::drive_quota,
            drive::drive_pick_upload,
            drive::drive_upload,
            mail::credentials::cancel_google_sign_in,
            providers::detect_mail_servers,
            providers::connect_icloud,
            providers::connect_caldav,
            account::current_user,
            account::update_profile,
            account::github_client_configured,
            account::set_github_client_id,
            account::start_github_sign_in,
            account::finish_github_sign_in,
            account::cancel_github_sign_in,
            account::sign_out,
            sync::sync_status,
            sync::set_sync_url,
            sync::sync_now,
            sync::upload_workspace_to_account,
            calendar::calendar_accounts,
            calendar::calendars,
            calendar::set_calendar_shown,
            calendar::show_only_calendar,
            calendar::events,
            calendar::pending_invitations,
            calendar::events_starting_soon,
            calendar::sync_calendar_now,
            calendar::create_event,
            calendar::update_event,
            calendar::delete_event,
            calendar::event_series,
            calendar::respond_event,
            calendar::calendar_event,
            meeting_notes::create_meeting_note,
            forge::forge_accounts,
            forge::add_forge_account,
            forge::forge_cli_account,
            forge::add_forge_cli_account,
            forge::start_forge_github_sign_in,
            forge::finish_forge_github_sign_in,
            forge::cancel_forge_github_sign_in,
            forge::gitlab_client_configured,
            forge::start_forge_gitlab_sign_in,
            forge::finish_forge_gitlab_sign_in,
            forge::cancel_forge_gitlab_sign_in,
            forge::remove_forge_account,
            forge::forge_inbox,
            forge::forge_account_repos,
            forge::set_forge_repo_followed,
            forge::forge_item,
            forge::sync_forges_now,
            forge::comment_on_forge_item,
            forge::forge_review,
            forge_detail::forge_item_detail,
            forge_detail::forge_item_checks,
            forge::forge_review_reply,
            forge::forge_review_resolve,
            forge::forge_review_submit,
            forge_actions::forge_review_verdict,
            forge_actions::forge_merge_options,
            forge_actions::forge_merge,
            forge_actions::forge_set_open,
            forge_actions::forge_set_draft,
            forge_actions::forge_rerun_ci,
            forge_repo_items::forge_repo_items,
            forge_repo_items::keep_forge_item,
            forge_pipelines::forge_pipelines,
            forge_pipelines::forge_pipeline_jobs,
            forge_pipelines::forge_job_log,
            links::open_external,
            links::open_chat_app,
            git::git_repos,
            git::add_git_repo,
            git::add_remote_git_repo,
            git::ssh_hosts,
            git::remove_git_repo,
            git::git_status,
            git::git_diff,
            git::git_line_counts,
            git::git_stage,
            git::git_stage_lines,
            git::git_commit,
            git::git_log,
            git::git_commit_diff,
            git::git_refs,
            git::git_branch,
            git::git_discard,
            git::git_stash,
            git::git_stash_diff,
            git::git_tag,
            git::git_search,
            git::git_compare,
            git::git_blame,
            git::git_operation,
            git::git_remote,
            meetings::join_meeting,
            meetings::toggle_meeting_float,
            calendar::start_instant_meeting,
            meetings::pick_meeting_notes_folder,
            trello::trello_status,
            trello::trello_sign_in,
            trello::trello_cancel_sign_in,
            trello::trello_open_token_page,
            trello::trello_save_token,
            trello::trello_sign_out,
            trello::trello_boards,
            trello::trello_board,
            trello::trello_move_card,
            trello::trello_create_card,
            trello::trello_set_due_complete,
            trello::trello_create_board,
            trello::trello_create_list,
            trello::trello_rename_list,
            trello::trello_archive_list,
            trello::trello_card,
            trello::trello_update_card,
            trello::trello_add_checklist,
            trello::trello_delete_checklist,
            trello::trello_add_check_item,
            trello::trello_update_check_item,
            trello::trello_delete_check_item,
            trello::trello_add_comment,
            telegram::telegram_status,
            telegram::telegram_send_code,
            telegram::telegram_sign_in,
            telegram::telegram_check_password,
            telegram::telegram_sign_out,
            telegram::telegram_chats,
            telegram::telegram_messages,
            telegram::telegram_search,
            telegram::telegram_send,
            telegram::telegram_react,
            telegram::telegram_media,
            telegram::telegram_media_file,
            telegram::telegram_send_file,
            telegram::telegram_send_voice,
            telegram::telegram_mark_read,
            telegram::telegram_start_chat,
            telegram::telegram_photo,
            whatsapp::whatsapp_status,
            whatsapp::whatsapp_sign_in,
            whatsapp::whatsapp_pair_phone,
            whatsapp::whatsapp_sign_out,
            whatsapp::whatsapp_chats,
            whatsapp::whatsapp_messages,
            whatsapp::whatsapp_search,
            whatsapp::whatsapp_older,
            whatsapp::whatsapp_send,
            whatsapp::whatsapp_react,
            whatsapp::whatsapp_media,
            whatsapp::whatsapp_media_file,
            media_cache::message_media_download,
            media_cache::message_media_open,
            media_cache::message_media_save,
            whatsapp::whatsapp_send_file,
            whatsapp::whatsapp_send_voice,
            whatsapp::whatsapp_mark_read,
            whatsapp::whatsapp_archive,
            whatsapp::whatsapp_start_chat,
            whatsapp::whatsapp_watch,
            whatsapp::whatsapp_photo,
        ])
        .typ::<agent::AgentEvent>()
        .typ::<apple_notes::AppleNotesProgress>()
        .typ::<code::CodeEvent>()
        .typ::<drive::DriveUploadEvent>()
        .typ::<notifications::NotificationsEvent>()
        .typ::<settings_file::SettingsEvent>()
        .constant("ICLOUD_DOMAINS", orbit_mail::autoconfig::ICLOUD_DOMAINS)
}

/// Opening SQLite and running migrations takes a few ms; the window waits for it.
fn open_store(app: &tauri::App) -> anyhow::Result<Store> {
    let data_dir = app.path().app_data_dir().context("no app data directory")?;
    std::fs::create_dir_all(&data_dir)
        .with_context(|| format!("cannot create {}", data_dir.display()))?;
    let db_path = data_dir.join("orbit.db");
    let store = tauri::async_runtime::block_on(Store::open(&db_path))
        .with_context(|| format!("cannot open {}", db_path.display()))?;
    let cutoff = orbit_core::OffsetDateTime::now_utc() - time::Duration::days(90);
    if let Err(error) = tauri::async_runtime::block_on(store.notifications().prune_before(cutoff)) {
        tracing::warn!(%error, "cannot prune old notifications");
    }
    tracing::info!(path = %db_path.display(), "workspace opened");
    Ok(store)
}

/// The first keychain read can wait on a macOS password prompt (after an update), holding the
/// secrets' lock. It runs on a blocking thread, and the workers that read secrets start once it
/// is answered, rather than each parking a tokio worker thread on that lock meanwhile.
fn start_secret_workers(app: &tauri::AppHandle) {
    let app = app.clone();
    let secrets = app.state::<mail::MailSecrets>().0.clone();
    tauri::async_runtime::spawn(async move {
        let warm_up =
            tauri::async_runtime::spawn_blocking(move || secrets.get(mail::secrets::WARM_UP_KEY))
                .await;
        match warm_up {
            Ok(Ok(_)) => {}
            Ok(Err(error)) => tracing::warn!(%error, "keychain not read at launch"),
            Err(error) => tracing::error!(%error, "keychain warm-up stopped"),
        }
        mail::start(&app);
        sync::start(&app);
        calendar::start(&app);
        forge::start(&app);
        telegram::start(&app);
    });
}

/// `orbit-desktop --mcp --db <path>`: serves the workspace to an MCP client over stdio
/// instead of opening the window. Returns the process exit code.
pub fn run_mcp(args: &[String]) -> i32 {
    // stdout carries the MCP protocol: logs must go to stderr.
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("warn")),
        )
        .init();
    let Some(db_path) = args
        .iter()
        .position(|arg| arg == "--db")
        .and_then(|at| args.get(at + 1))
    else {
        tracing::error!("usage: orbit-desktop --mcp --db <path to orbit.db>");
        return 2;
    };
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            tracing::error!(%error, "cannot start the async runtime");
            return 1;
        }
    };
    let db_path = std::path::Path::new(db_path);
    let secrets = mail::secrets::from_env();
    let accounts = trello::stored_accounts_for_tools(secrets.as_ref());
    let kanban = (!accounts.is_empty()).then(|| {
        let settings = db_path.with_file_name("settings.json");
        trello::tools_kanban(accounts, settings)
    });
    match runtime.block_on(orbit_mcp::serve_stdio(db_path, kanban)) {
        Ok(()) => 0,
        Err(error) => {
            tracing::error!("{error}");
            1
        }
    }
}

/// `orbit-desktop --code-approval <address>`: the approval tool Claude Code calls before acting
/// (MCP over stdio), relaying each question to the running app. Returns the exit code.
pub fn run_code_approval(address: Option<&String>) -> i32 {
    run_relay(
        "usage: orbit-desktop --code-approval <address>",
        address,
        orbit_code::approval::serve_stdio,
    )
}

/// `orbit-desktop --orbit-tools <address>`: the chat assistant's tools for Claude Code (MCP over
/// stdio), each list and call relayed to the running app. Returns the exit code.
pub fn run_orbit_tools(address: Option<&String>) -> i32 {
    run_relay(
        "usage: orbit-desktop --orbit-tools <address>",
        address,
        orbit_code::tools::serve_stdio,
    )
}

/// A tiny MCP server over stdio that relays to the running app at `address`.
fn run_relay<F>(usage: &str, address: Option<&String>, serve: impl FnOnce(String) -> F) -> i32
where
    F: std::future::Future<Output = Result<(), orbit_code::CodeError>>,
{
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .with_env_filter(EnvFilter::new("warn"))
        .init();
    let Some(address) = address else {
        tracing::error!("{usage}");
        return 2;
    };
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            tracing::error!(%error, "cannot start the async runtime");
            return 1;
        }
    };
    match runtime.block_on(serve(address.clone())) {
        Ok(()) => 0,
        Err(error) => {
            tracing::error!("{error}");
            1
        }
    }
}

pub fn run() -> anyhow::Result<()> {
    logs::init();

    let builder = specta_builder();
    // Registered first: a second launch must stop before it opens orbit.db or the chat sessions.
    let app = tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _, _| {
        tray::show_main(app);
    }));
    // macOS's default menu binds ⌘W to closing the window; Orbit's own menu leaves it to splits.
    #[cfg(target_os = "macos")]
    let app = app.menu(app_menu::app_menu);
    app.plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(links::navigation_guard(meetings::MEETING_WINDOW))
        .manage(vaults::VaultWatchers::default())
        .manage(mail::credentials::GoogleState::default())
        .manage(account::DeviceSignIn::default())
        .manage(forge::ForgeSignIn::default())
        .manage(forge::GitLabSignIn::default())
        .manage(sync::SyncState::default())
        .manage(calendar::CalendarState::default())
        .manage(agent::AgentState::default())
        .manage(code::CodeState::default())
        .manage(mail::MailSecrets(std::sync::Arc::from(
            mail::secrets::from_env(),
        )))
        .manage(drop::DroppedPaths::default())
        .manage(telegram::TelegramState::default())
        .manage(trello::TrelloState::default())
        .manage(mail_photos::MailPhotos::default())
        .manage(whatsapp::WhatsAppState::default())
        // With `unstable`, every webview is a window child: drops come as webview events.
        .on_webview_event(|webview, event| {
            if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                webview.state::<drop::DroppedPaths>().remember(paths);
            }
        })
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app);
            logs::write_to_file(app.handle());
            let store = open_store(app);
            let (icon, glass, app_icon, meeting_notes) = match &store {
                Ok(store) => tauri::async_runtime::block_on(async {
                    (
                        tray::stored_icon(store).await,
                        windows::stored_glass(store).await,
                        app_icon::stored_icon(store).await,
                        meetings::stored_notes_on(store).await,
                    )
                }),
                Err(_) => (
                    tray::TrayIconChoice::default(),
                    false,
                    app_icon::AppIconChoice::default(),
                    true,
                ),
            };
            // The SQLite values only seed a new settings.json; the file decides from then on.
            let file = match app.path().app_data_dir() {
                Ok(dir) => {
                    let file = Arc::new(settings_file::SettingsFile::open(
                        &dir,
                        &settings_file::initial(icon, app_icon, meeting_notes),
                    ));
                    app.manage(file.clone());
                    settings_file::watch(app.handle());
                    Some(file)
                }
                Err(error) => {
                    tracing::warn!(%error, "no app data directory for settings.json");
                    None
                }
            };
            let settings = file.as_ref().map_or_else(
                || settings_file::initial(icon, app_icon, meeting_notes),
                |file| file.value(),
            );
            // Notifications, AI and sync settings move from SQLite into the file (ADR 0042).
            let store = match (store, &file) {
                (Ok(store), Some(file)) => {
                    tauri::async_runtime::block_on(file.adopt_database_values(&store));
                    Ok(store.with_settings_source(file.clone()))
                }
                (store, _) => store,
            };
            let icon = settings_file::tray_choice(&settings);
            let app_icon = settings_file::app_icon_choice(&settings);
            if let Err(error) = app_icon::show(app.handle(), app_icon) {
                tracing::warn!(%error, "cannot show the app icon");
            }
            if glass {
                if let Some(window) = app.get_window("main") {
                    windows::apply_glass(&window, true);
                }
            }
            if let Err(error) = tray::create(app.handle(), icon) {
                tracing::warn!(%error, "cannot show the tray icon");
            }
            // Tauri panics on a setup error, which closes the app with no message; show it instead.
            match store {
                Ok(store) => {
                    let index_dir = app.path().app_data_dir()?.join("search-index");
                    indexer::start(app.handle(), store.clone(), &index_dir);
                    app.manage(store);
                    notifications::listen_for_clicks(app.handle());
                    notifications::start(app.handle());
                    digest::start(app.handle());
                    note_trash::start(app.handle());
                    vaults::start(app.handle());
                    changes::start_polling(app.handle());
                    whatsapp::start(app.handle());
                    start_secret_workers(app.handle());
                    let handle = app.handle().clone();
                    let store = handle.state::<Store>().inner().clone();
                    let files = doc_files::files_root(&handle);
                    tauri::async_runtime::spawn(async move {
                        tray::relabel(&handle, notifications::locale(&store).await);
                        if let Ok(files) = files {
                            if let Err(error) = doc_files::prune(&store, &files).await {
                                tracing::warn!(?error, "files of deleted docs not removed");
                            }
                        }
                    });
                }
                Err(error) => {
                    tracing::error!("{error:#}");
                    app.manage(commands::StartupError(format!("{error:#}")));
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .context("tauri runtime failed")?
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { code, api, .. } = &event {
                quit::on_exit_requested(app, *code, api);
            }
        });
    Ok(())
}

#[cfg(test)]
mod tests {
    use specta_typescript::Typescript;

    #[test]
    fn export_bindings() {
        super::specta_builder()
            .export(Typescript::default(), "../src/bindings.ts")
            .expect("bindings export failed");
    }
}
