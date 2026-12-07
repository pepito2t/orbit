use crate::parse::ParsedMessage;

/// Key shared by every message of a conversation: the first Message-ID of the chain.
/// A reply carries it in `References` (or at least `In-Reply-To`), so replies group with their
/// original even when they arrive first.
pub fn thread_key(message: &ParsedMessage) -> String {
    message
        .references
        .first()
        .or(message.in_reply_to.as_ref())
        .or(message.message_id.as_ref())
        .map(|id| id.trim_matches(['<', '>']).to_ascii_lowercase())
        .unwrap_or_else(|| {
            format!(
                "subject:{}",
                normalize_subject(&message.subject).to_lowercase()
            )
        })
}

/// "RE: Fwd: Re[2]: Budget" → "Budget".
pub fn normalize_subject(subject: &str) -> String {
    let mut rest = subject.trim();
    loop {
        let lower = rest.to_ascii_lowercase();
        let prefix = ["re:", "fwd:", "fw:", "tr:", "aw:", "wg:", "réf:"]
            .iter()
            .find(|prefix| lower.starts_with(**prefix))
            .map(|prefix| prefix.len())
            .or_else(|| {
                // "Re[2]:" style.
                let bracket = lower.strip_prefix("re[")?;
                let close = bracket.find("]:")?;
                Some(3 + close + 2)
            });
        match prefix {
            Some(len) if rest.is_char_boundary(len) => rest = rest[len..].trim_start(),
            _ => return rest.to_owned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(id: &str, in_reply_to: Option<&str>, references: &[&str]) -> ParsedMessage {
        ParsedMessage {
            message_id: Some(id.into()),
            in_reply_to: in_reply_to.map(Into::into),
            references: references.iter().map(|r| (*r).to_owned()).collect(),
            subject: "Budget".into(),
            ..ParsedMessage::default()
        }
    }

    #[test]
    fn replies_share_the_key_of_the_first_message() {
        let first = message("a@x", None, &[]);
        let reply = message("b@x", Some("a@x"), &["a@x"]);
        let reply_to_reply = message("c@x", Some("b@x"), &["a@x", "b@x"]);
        let bare_reply = message("d@x", Some("a@x"), &[]);
        let key = thread_key(&first);
        assert_eq!(thread_key(&reply), key);
        assert_eq!(thread_key(&reply_to_reply), key);
        assert_eq!(thread_key(&bare_reply), key);
    }

    #[test]
    fn strips_reply_and_forward_prefixes() {
        assert_eq!(normalize_subject("RE: Fwd: Re[2]: Budget Q1"), "Budget Q1");
        assert_eq!(normalize_subject("TR: Réunion"), "Réunion");
        assert_eq!(normalize_subject("Reunion"), "Reunion");
    }
}
