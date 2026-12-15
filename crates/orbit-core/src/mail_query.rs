//! What the mail search box holds: free text and `operator:value` filters. This is the only
//! parser: the local search and the server's IMAP SEARCH are both built from its result.

use time::Date;

/// One free word, or one quoted phrase.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueryText {
    pub text: String,
    pub phrase: bool,
}

/// Filters add up, except `folders` and `accounts`: any of them will do.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MailQuery {
    pub text: Vec<QueryText>,
    pub from: Vec<String>,
    /// To or Cc.
    pub to: Vec<String>,
    pub subject: Vec<String>,
    pub has_attachment: bool,
    pub unread: bool,
    pub starred: bool,
    /// First day wanted.
    pub after: Option<Date>,
    /// First day no longer wanted.
    pub before: Option<Date>,
    pub folders: Vec<String>,
    pub accounts: Vec<String>,
    /// The input ends in the middle of a free word, which may then match as a prefix.
    typing: bool,
}

impl MailQuery {
    /// An unknown operator, or a value that makes no sense (`before:soon`), is plain text. An
    /// operator still without its value is left out, so results don't vanish while typing it.
    pub fn parse(input: &str) -> MailQuery {
        let input = input
            .replace(['«', '»', '“', '”'], "\"")
            .replace(char::is_control, " ");
        let mut query = MailQuery::default();
        let mut rest = input.trim_start();
        while !rest.is_empty() {
            rest = match rest.strip_prefix('"') {
                Some(quoted) => {
                    let (phrase, after) = quoted.split_once('"').unwrap_or((quoted, ""));
                    query.push_text(phrase, true);
                    after
                }
                None => query.read_word(rest),
            }
            .trim_start();
        }
        query.typing &= !input.ends_with(char::is_whitespace);
        query
    }

    /// Takes one word or `operator:value` from the start of `rest`; returns what follows it.
    fn read_word<'a>(&mut self, rest: &'a str) -> &'a str {
        let end = rest
            .find(|c: char| c.is_whitespace() || c == '"')
            .unwrap_or(rest.len());
        let (word, after) = rest.split_at(end);
        if let Some((name, value)) = word.split_once(':') {
            let (value, after) = match after.strip_prefix('"') {
                Some(quoted) if value.is_empty() => quoted.split_once('"').unwrap_or((quoted, "")),
                _ => (value, after),
            };
            if self.apply(&name.to_lowercase(), value.trim()) {
                self.typing = false;
                return after;
            }
        }
        self.push_text(word, false);
        after
    }

    fn push_text(&mut self, text: &str, phrase: bool) {
        let text = text.trim();
        if !text.is_empty() {
            self.text.push(QueryText {
                text: text.to_owned(),
                phrase,
            });
        }
        self.typing = !phrase;
    }

    /// `false` when this is not a filter.
    fn apply(&mut self, name: &str, value: &str) -> bool {
        let known = [
            "from", "to", "subject", "in", "account", "has", "is", "after", "before",
        ];
        if value.is_empty() {
            return known.contains(&name);
        }
        match (name, value.to_lowercase().as_str()) {
            ("from", _) => self.from.push(value.to_owned()),
            ("to", _) => self.to.push(value.to_owned()),
            ("subject", _) => self.subject.push(value.to_owned()),
            ("in", _) => self.folders.push(value.to_owned()),
            ("account", _) => self.accounts.push(value.to_owned()),
            ("has", "attachment") => self.has_attachment = true,
            ("is", "unread") => self.unread = true,
            ("is", "starred") => self.starred = true,
            ("after", _) => match full_date(value) {
                Some(day) => self.after = Some(day),
                None => return false,
            },
            ("before", _) => match full_date(value) {
                Some(day) => self.before = Some(day),
                None => return false,
            },
            _ => return false,
        }
        true
    }

    /// Nothing to search for.
    pub fn is_empty(&self) -> bool {
        *self
            == MailQuery {
                typing: self.typing,
                ..MailQuery::default()
            }
    }

    /// The free text as the full-text index reads it, `None` without any. A trailing space tells
    /// the index the last word is whole.
    pub fn index_text(&self) -> Option<String> {
        if self.text.is_empty() {
            return None;
        }
        let parts: Vec<String> = self
            .text
            .iter()
            .map(|part| {
                if part.phrase {
                    format!("\"{}\"", part.text)
                } else {
                    part.text.clone()
                }
            })
            .collect();
        let end = if self.typing { "" } else { " " };
        Some(format!("{}{end}", parts.join(" ")))
    }
}

/// Strictly YYYY-MM-DD: a year still being typed ("after:202") is not a date yet.
fn full_date(text: &str) -> Option<Date> {
    let digits = text.bytes().enumerate().all(|(at, byte)| match at {
        4 | 7 => byte == b'-',
        _ => byte.is_ascii_digit(),
    });
    (text.len() == 10 && digits)
        .then(|| crate::parse_due_date(text).ok())
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(query: &MailQuery) -> Vec<(&str, bool)> {
        query
            .text
            .iter()
            .map(|part| (part.text.as_str(), part.phrase))
            .collect()
    }

    #[test]
    fn filters_combine_with_free_text_in_any_order() {
        let query = MailQuery::parse(
            "budget from:priya TO:\"Mei Lin\" subject:launch has:attachment is:unread IS:Starred \
             after:2026-01-31 before:2026-12-01 in:inbox in:\"Client work\" account:me@x.ch 2027",
        );
        assert_eq!(words(&query), [("budget", false), ("2027", false)]);
        assert_eq!(query.from, ["priya"]);
        assert_eq!(query.to, ["Mei Lin"]);
        assert_eq!(query.subject, ["launch"]);
        assert!(query.has_attachment && query.unread && query.starred);
        let day = |date: Option<Date>| date.map(|date| date.to_string());
        assert_eq!(day(query.after).as_deref(), Some("2026-01-31"));
        assert_eq!(day(query.before).as_deref(), Some("2026-12-01"));
        assert_eq!(query.folders, ["inbox", "Client work"]);
        assert_eq!(query.accounts, ["me@x.ch"]);
    }

    #[test]
    fn unknown_operators_and_senseless_values_are_plain_text() {
        let query = MailQuery::parse(
            "re:budget https://orbit.test is:late has:wings after:soon before:2026-02-30 after:202",
        );
        assert_eq!(
            query.text.iter().map(|part| &part.text).collect::<Vec<_>>(),
            [
                "re:budget",
                "https://orbit.test",
                "is:late",
                "has:wings",
                "after:soon",
                "before:2026-02-30",
                "after:202"
            ]
        );
        assert_eq!(query.after, None);
        assert_eq!(
            words(&MailQuery::parse("foo:\"a b\"")),
            [("foo:", false), ("a b", true)]
        );
    }

    #[test]
    fn quotes_make_phrases_and_an_unclosed_one_runs_to_the_end() {
        let query = MailQuery::parse("« lundi matin » “two words” \"from:priya\" \"open end");
        assert_eq!(
            words(&query),
            [
                ("lundi matin", true),
                ("two words", true),
                ("from:priya", true),
                ("open end", true)
            ]
        );
        assert!(query.from.is_empty());
        assert_eq!(MailQuery::parse("from:\"Priya Sh").from, ["Priya Sh"]);
    }

    #[test]
    fn an_operator_without_its_value_filters_nothing_yet() {
        for input in ["", "   ", "from:", "from:\"\"", "is:", "after:", "\"\""] {
            assert!(MailQuery::parse(input).is_empty(), "{input}");
            assert_eq!(MailQuery::parse(input).index_text(), None, "{input}");
        }
        assert!(!MailQuery::parse("is:unread").is_empty());
    }

    #[test]
    fn only_a_last_free_word_being_typed_is_a_prefix() {
        let text = |input: &str| MailQuery::parse(input).index_text();
        assert_eq!(text("launch bud").as_deref(), Some("launch bud"));
        assert_eq!(text("launch bud ").as_deref(), Some("launch bud "));
        assert_eq!(text("bud from:priya").as_deref(), Some("bud "));
        assert_eq!(text("a \"b c\"").as_deref(), Some("a \"b c\" "));
    }

    #[test]
    fn line_breaks_never_survive() {
        let query = MailQuery::parse("from:\"a\r\nA1 DELETE INBOX\" x\r\ny");
        assert_eq!(query.from, ["a  A1 DELETE INBOX"]);
        assert_eq!(words(&query), [("x", false), ("y", false)]);
    }
}
