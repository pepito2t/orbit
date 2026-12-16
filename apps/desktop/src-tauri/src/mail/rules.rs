//! Sorting rules (ADR 0082): the commands of Settings › Apps › Mail, and the step that sorts new
//! inbox mail at the end of a pass, before it is announced.

use orbit_core::Uuid;
use orbit_store::mail::{MailFolder, MailRule};
use orbit_store::Store;
use serde::{Deserialize, Serialize};
use tauri::State;

use super::sync::NewMail;
use super::{kick, MailCategory};
use crate::changes::mark_seen;
use crate::error::CommandError;

/// A rule as the form edits it. Conditions left empty are not checked.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct MailRuleForm {
    pub enabled: bool,
    /// `None`: every account.
    pub account_id: Option<Uuid>,
    /// An address, or a domain with its subdomains.
    pub sender: String,
    /// The same, for any To or Cc address.
    pub recipient: String,
    /// Part of the subject.
    pub subject: String,
    pub has_attachment: bool,
    pub archive: bool,
    /// The server's name of a folder of `account_id`.
    pub folder: Option<String>,
    pub mark_read: bool,
    pub star: bool,
    pub category: Option<MailCategory>,
}

#[derive(Debug, Serialize, specta::Type)]
pub struct MailRuleView {
    pub id: Uuid,
    /// The folder it files in is gone: matching mail stays in the inbox.
    pub broken: bool,
    pub rule: MailRuleForm,
}

impl From<MailRule> for MailRuleForm {
    fn from(rule: MailRule) -> Self {
        MailRuleForm {
            enabled: rule.enabled,
            account_id: rule.account,
            sender: rule.sender,
            recipient: rule.recipient,
            subject: rule.subject,
            has_attachment: rule.has_attachment,
            archive: rule.archive,
            folder: rule.folder,
            mark_read: rule.mark_read,
            star: rule.star,
            category: rule.category.as_deref().map(MailCategory::parse),
        }
    }
}

/// Files in a folder one of its accounts does not have. An account never synced is not judged.
fn is_broken(rule: &MailRule, folders: &[(Uuid, MailFolder)]) -> bool {
    folders
        .chunk_by(|(one, _), (other, _)| one == other)
        .filter(|own| {
            own.first()
                .is_some_and(|(owner, _)| rule.account.is_none_or(|id| id == *owner))
        })
        .any(|own| {
            let own: Vec<MailFolder> = own.iter().map(|(_, folder)| folder.clone()).collect();
            rule.destination(&own).is_err()
        })
}

fn is_address_or_domain(text: &str) -> bool {
    let text = text.strip_prefix('@').unwrap_or(text);
    let domain = text.rsplit_once('@').map_or(text, |(_, domain)| domain);
    !text.contains(char::is_whitespace)
        && !text.starts_with('@')
        && domain.contains('.')
        && domain.split('.').all(|part| !part.is_empty())
}

fn checked(
    id: Uuid,
    form: MailRuleForm,
    folders: &[(Uuid, MailFolder)],
) -> Result<MailRule, CommandError> {
    let rule = MailRule {
        id,
        enabled: form.enabled,
        account: form.account_id,
        sender: form.sender.trim().to_owned(),
        recipient: form.recipient.trim().to_owned(),
        subject: form.subject.trim().to_owned(),
        has_attachment: form.has_attachment,
        archive: form.archive,
        folder: form.folder,
        mark_read: form.mark_read,
        star: form.star,
        category: form.category.map(|category| category.as_str().to_owned()),
    };
    if !rule.has_condition() {
        return Err(CommandError::invalid("Add at least one condition."));
    }
    for address in [&rule.sender, &rule.recipient] {
        if !address.is_empty() && !is_address_or_domain(address) {
            return Err(CommandError::invalid(
                "Type a whole address (ana@example.com) or a domain (example.com).",
            ));
        }
    }
    let files = rule.archive || rule.folder.is_some();
    if !(files || rule.mark_read || rule.star || rule.category.is_some()) {
        return Err(CommandError::invalid("Choose at least one action."));
    }
    if rule.folder.is_some() && (rule.archive || rule.account.is_none()) {
        return Err(CommandError::invalid(
            "Choose one account to file mail in one of its folders.",
        ));
    }
    // A broken rule can still be turned off, not saved to run.
    if rule.enabled && rule.folder.is_some() && is_broken(&rule, folders) {
        return Err(CommandError::invalid("This account has no such folder."));
    }
    Ok(rule)
}

/// Every rule, in the order they are tried.
#[tauri::command]
#[specta::specta]
pub async fn mail_rules(store: State<'_, Store>) -> Result<Vec<MailRuleView>, CommandError> {
    let folders = store.mail().every_folder().await?;
    let rules = store.mail().rules().await?;
    Ok(rules
        .into_iter()
        .map(|rule| MailRuleView {
            id: rule.id,
            broken: is_broken(&rule, &folders),
            rule: rule.into(),
        })
        .collect())
}

/// Adds a rule after the others (no `id`), or changes one. It sorts mail that arrives from now on.
#[tauri::command]
#[specta::specta]
pub async fn save_mail_rule(
    store: State<'_, Store>,
    id: Option<Uuid>,
    rule: MailRuleForm,
) -> Result<(), CommandError> {
    let folders = store.mail().every_folder().await?;
    let rule = checked(id.unwrap_or_else(Uuid::now_v7), rule, &folders)?;
    store.mail().save_rule(&rule).await?;
    mark_seen(&store).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn delete_mail_rule(store: State<'_, Store>, id: Uuid) -> Result<(), CommandError> {
    store.mail().delete_rule(id).await?;
    mark_seen(&store).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn order_mail_rules(store: State<'_, Store>, ids: Vec<Uuid>) -> Result<(), CommandError> {
    store.mail().order_rules(&ids).await?;
    mark_seen(&store).await;
    Ok(())
}

/// How many conversations already in the inbox `apply_mail_rule` would sort.
#[tauri::command]
#[specta::specta]
pub async fn count_mail_rule_matches(
    store: State<'_, Store>,
    id: Uuid,
) -> Result<u32, CommandError> {
    Ok(store.mail().count_rule_matches(id).await?)
}

/// Sorts the mail already in the inbox with one rule: here at once, on the server at the next
/// pass. Returns how many conversations it touched.
#[tauri::command]
#[specta::specta]
pub async fn apply_mail_rule(store: State<'_, Store>, id: Uuid) -> Result<u32, CommandError> {
    let sorted = store.mail().apply_rule(id).await?;
    mark_seen(&store).await;
    kick();
    Ok(sorted)
}

/// Sorts the account's new mail, and takes out of `fresh` what a rule filed away or read. A
/// failure leaves the mail in the inbox for the next pass: it must not stop the sync.
pub(super) async fn sort_new_mail(store: &Store, account: Uuid, fresh: &mut Vec<NewMail>) {
    let sorted = match store.mail().sort_new_mail(account).await {
        Ok(sorted) => sorted,
        Err(error) => {
            tracing::error!(%error, "mail rules not applied");
            return;
        }
    };
    if sorted.is_empty() {
        return;
    }
    fresh.retain_mut(|mail| {
        let Some(done) = sorted.iter().find(|done| done.message == mail.message_id) else {
            return true;
        };
        if let Some(category) = &done.category {
            mail.important = category == MailCategory::Signal.as_str();
        }
        !done.silent
    });
    // The server gets the changes now rather than at the next regular pass.
    kick();
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;
    use orbit_store::mail::FolderCursor;

    fn form() -> MailRuleForm {
        MailRuleForm {
            enabled: true,
            account_id: None,
            sender: " shop.ch ".into(),
            recipient: String::new(),
            subject: String::new(),
            has_attachment: false,
            archive: true,
            folder: None,
            mark_read: false,
            star: false,
            category: None,
        }
    }

    fn folder(name: &str, role: Option<&str>) -> MailFolder {
        MailFolder {
            name: name.into(),
            display: name.into(),
            delimiter: None,
            role: role.map(str::to_owned),
            selectable: true,
            cursor: FolderCursor::default(),
        }
    }

    #[test]
    fn a_rule_needs_a_condition_an_action_and_a_folder_that_exists() {
        let account = Uuid::now_v7();
        let folders = [
            (account, folder("Archive", Some("archive"))),
            (account, folder("Shops", None)),
            (account, folder("Trash", Some("trash"))),
        ];
        let check = |form: MailRuleForm| checked(Uuid::now_v7(), form, &folders);
        assert_eq!(check(form()).unwrap().sender, "shop.ch");
        let filed = |account_id: Option<Uuid>, name: &str| MailRuleForm {
            account_id,
            archive: false,
            folder: Some(name.into()),
            ..form()
        };
        assert!(check(filed(Some(account), "Shops")).is_ok());
        let off = MailRuleForm {
            enabled: false,
            ..filed(Some(account), "Gone")
        };
        assert!(check(off).is_ok(), "a broken rule can be turned off");
        let refused = [
            filed(None, "Shops"),
            filed(Some(account), "Gone"),
            filed(Some(account), "Trash"),
            MailRuleForm {
                sender: "  ".into(),
                ..form()
            },
            MailRuleForm {
                archive: false,
                ..form()
            },
        ];
        for form in refused {
            assert!(check(form.clone()).is_err(), "{form:?}");
        }
        for sender in ["ana", "ana@", "ana b@x.ch", "@", "x..ch", ".ch"] {
            let form = MailRuleForm {
                sender: sender.into(),
                ..form()
            };
            assert!(check(form).is_err(), "{sender}");
        }
    }

    #[test]
    fn a_rule_is_broken_when_one_of_its_accounts_lacks_the_folder() {
        let (one, two) = (Uuid::now_v7(), Uuid::now_v7());
        let folders = [
            (one, folder("Archive", Some("archive"))),
            (two, folder("INBOX", Some("inbox"))),
        ];
        let rule = |account_id| {
            let form = MailRuleForm {
                account_id,
                ..form()
            };
            checked(Uuid::now_v7(), form, &folders).unwrap()
        };
        assert!(is_broken(&rule(None), &folders));
        assert!(!is_broken(&rule(Some(one)), &folders));
        assert!(
            !is_broken(&rule(Some(Uuid::now_v7())), &folders),
            "an account not synced yet is not judged"
        );
    }
}
