use crate::parse::ParsedMessage;

/// Signal: written by a person for you. Noise: newsletters, receipts, notifications, promos.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Category {
    Signal,
    Noise,
}

impl Category {
    pub fn as_str(self) -> &'static str {
        match self {
            Category::Signal => "signal",
            Category::Noise => "noise",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "signal" => Some(Category::Signal),
            "noise" => Some(Category::Noise),
            _ => None,
        }
    }
}

const AUTOMATED_SENDERS: &[&str] = &[
    "noreply",
    "no-reply",
    "donotreply",
    "do-not-reply",
    "notifications",
    "notification",
    "newsletter",
    "mailer-daemon",
    "bounce",
    "marketing",
    "news",
];

/// Header heuristics; a per-sender rule chosen by the user takes precedence over this.
pub fn classify(message: &ParsedMessage) -> Category {
    let bulk_precedence = message.precedence.as_deref().is_some_and(|value| {
        matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "bulk" | "list" | "junk"
        )
    });
    let auto_submitted = message
        .auto_submitted
        .as_deref()
        .is_some_and(|value| !value.trim().eq_ignore_ascii_case("no"));
    let automated_sender = message.from.as_ref().is_some_and(|from| {
        let local = from
            .address
            .split('@')
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase();
        AUTOMATED_SENDERS.iter().any(|marker| {
            local == *marker
                || local.starts_with(&format!("{marker}-"))
                || local.starts_with(&format!("{marker}."))
                || local.contains(&format!("+{marker}"))
        }) || local.starts_with("noreply")
            || local.starts_with("no-reply")
    });
    if message.list_unsubscribe
        || message.list_id
        || bulk_precedence
        || auto_submitted
        || automated_sender
    {
        Category::Noise
    } else {
        Category::Signal
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parse::Address;

    fn from(address: &str) -> ParsedMessage {
        ParsedMessage {
            from: Some(Address {
                name: None,
                address: address.into(),
            }),
            ..ParsedMessage::default()
        }
    }

    #[test]
    fn a_person_writing_is_signal() {
        assert_eq!(classify(&from("camille@example.com")), Category::Signal);
    }

    #[test]
    fn mailing_lists_and_bulk_mail_are_noise() {
        let mut newsletter = from("camille@example.com");
        newsletter.list_unsubscribe = true;
        assert_eq!(classify(&newsletter), Category::Noise);

        let mut bulk = from("shop@example.com");
        bulk.precedence = Some("Bulk".into());
        assert_eq!(classify(&bulk), Category::Noise);

        let mut auto = from("system@example.com");
        auto.auto_submitted = Some("auto-generated".into());
        assert_eq!(classify(&auto), Category::Noise);
        auto.auto_submitted = Some("no".into());
        assert_eq!(classify(&auto), Category::Signal);
    }

    #[test]
    fn automated_senders_are_noise() {
        for address in [
            "noreply@github.com",
            "no-reply@bank.ch",
            "notifications@app.io",
            "noreply-alerts@x.com",
        ] {
            assert_eq!(classify(&from(address)), Category::Noise, "{address}");
        }
        assert_eq!(
            classify(&from("newsroom.editor@example.com")),
            Category::Signal
        );
    }
}
