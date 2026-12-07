use lettre::message::header::ContentType;
use lettre::message::Mailbox;
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

use crate::parse::Address;
use crate::{is_loopback, Credential, MailError, Security, ServerConfig, CONNECT_TIMEOUT};

/// A message to send. `in_reply_to` / `references` keep a reply in its conversation.
#[derive(Debug, Clone, Default)]
pub struct Outgoing {
    pub from: Address,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub subject: String,
    pub text: String,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
}

fn mailbox(address: &Address) -> Result<Mailbox, MailError> {
    let email = address
        .address
        .parse()
        .map_err(|_| MailError::Build(format!("invalid address: {}", address.address)))?;
    Ok(Mailbox::new(address.name.clone(), email))
}

/// The message and its raw bytes (to keep a copy in the Sent folder).
pub fn build_message(outgoing: &Outgoing) -> Result<(Message, Vec<u8>), MailError> {
    if outgoing.to.is_empty() && outgoing.cc.is_empty() {
        return Err(MailError::Build("no recipient".into()));
    }
    let mut builder = Message::builder()
        .from(mailbox(&outgoing.from)?)
        .subject(outgoing.subject.clone())
        .message_id(None)
        .header(ContentType::TEXT_PLAIN);
    for to in &outgoing.to {
        builder = builder.to(mailbox(to)?);
    }
    for cc in &outgoing.cc {
        builder = builder.cc(mailbox(cc)?);
    }
    if let Some(id) = &outgoing.in_reply_to {
        builder = builder.in_reply_to(format!("<{}>", id.trim_matches(['<', '>'])));
    }
    if !outgoing.references.is_empty() {
        let references = outgoing
            .references
            .iter()
            .map(|id| format!("<{}>", id.trim_matches(['<', '>'])))
            .collect::<Vec<_>>()
            .join(" ");
        builder = builder.references(references);
    }
    let message = builder
        .body(outgoing.text.clone())
        .map_err(|error| MailError::Build(error.to_string()))?;
    let raw = message.formatted();
    Ok((message, raw))
}

fn smtp_error(error: lettre::transport::smtp::Error) -> MailError {
    MailError::Smtp(error.to_string())
}

/// Implicit TLS (465) or STARTTLS (587); plain text only to localhost.
fn transport(config: &ServerConfig) -> Result<AsyncSmtpTransport<Tokio1Executor>, MailError> {
    let builder = match config.security {
        Security::Tls => {
            AsyncSmtpTransport::<Tokio1Executor>::relay(&config.host).map_err(smtp_error)?
        }
        Security::StartTls => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&config.host)
            .map_err(smtp_error)?,
        Security::Plain => {
            if !is_loopback(&config.host) {
                return Err(MailError::PlainTextRefused(config.host.clone()));
            }
            AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&config.host)
        }
    };
    let mut builder = builder.port(config.port).timeout(Some(CONNECT_TIMEOUT));
    if !config.username.is_empty() {
        builder = match &config.credential {
            Credential::Password(password) => {
                builder.credentials(Credentials::new(config.username.clone(), password.clone()))
            }
            Credential::OAuth2(token) => builder
                .credentials(Credentials::new(config.username.clone(), token.clone()))
                .authentication(vec![Mechanism::Xoauth2]),
        };
    }
    Ok(builder.build())
}

pub async fn send(config: &ServerConfig, message: Message) -> Result<(), MailError> {
    transport(config)?.send(message).await.map_err(smtp_error)?;
    Ok(())
}

/// Connects, negotiates TLS and logs in, without sending anything.
pub async fn check_smtp(config: &ServerConfig) -> Result<(), MailError> {
    if transport(config)?
        .test_connection()
        .await
        .map_err(smtp_error)?
    {
        Ok(())
    } else {
        Err(MailError::Smtp("the server closed the connection".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn address(email: &str) -> Address {
        Address {
            name: None,
            address: email.into(),
        }
    }

    #[test]
    fn builds_a_threaded_reply() {
        let (_, raw) = build_message(&Outgoing {
            from: Address {
                name: Some("Thomas".into()),
                address: "thomas@orbit.test".into(),
            },
            to: vec![address("camille@example.com")],
            cc: vec![address("ana@orbit.test")],
            subject: "Re: Budget".into(),
            text: "Merci, c'est noté.".into(),
            in_reply_to: Some("b@example.com".into()),
            references: vec!["a@example.com".into(), "b@example.com".into()],
        })
        .unwrap();
        let parsed = crate::parse_message(&raw).unwrap();
        assert_eq!(parsed.in_reply_to.as_deref(), Some("b@example.com"));
        assert_eq!(parsed.references, vec!["a@example.com", "b@example.com"]);
        assert_eq!(parsed.cc[0].address, "ana@orbit.test");
        assert_eq!(parsed.text, "Merci, c'est noté.");
        assert!(parsed.message_id.is_some());
    }

    #[test]
    fn refuses_messages_without_recipients_and_bad_addresses() {
        let base = Outgoing {
            from: address("thomas@orbit.test"),
            ..Outgoing::default()
        };
        assert!(matches!(build_message(&base), Err(MailError::Build(_))));
        let bad = Outgoing {
            to: vec![address("not an address")],
            ..base
        };
        assert!(matches!(build_message(&bad), Err(MailError::Build(_))));
    }
}
