use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::CoreError;

/// Property keys used for task fields.
pub const STATUS_KEY: &str = "status";
pub const PRIORITY_KEY: &str = "priority";
pub const DUE_KEY: &str = "due";
pub const REMIND_KEY: &str = "remind_at";
pub const ASSIGNEES_KEY: &str = "assignees";
pub const FAVORITE_KEY: &str = "favorite";

const ASSIGNEE_SEPARATOR: char = '\n';

/// Trimmed, non-empty, without repeats (case-insensitive), in the order given.
pub fn normalize_assignees<S: AsRef<str>>(names: &[S]) -> Vec<String> {
    let mut kept: Vec<String> = Vec::new();
    for name in names.iter().map(|name| name.as_ref().trim()) {
        let known = kept
            .iter()
            .any(|seen| seen.to_lowercase() == name.to_lowercase());
        if !name.is_empty() && !known {
            kept.push(name.to_owned());
        }
    }
    kept
}

/// Assignee names are stored in one text property, one per line.
pub fn join_assignees(names: &[String]) -> String {
    names.join(&ASSIGNEE_SEPARATOR.to_string())
}

pub fn split_assignees(stored: &str) -> Vec<String> {
    normalize_assignees(&stored.split(ASSIGNEE_SEPARATOR).collect::<Vec<_>>())
}

macro_rules! string_enum {
    ($name:ident { $($variant:ident => $text:literal),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        #[cfg_attr(feature = "specta", derive(specta::Type))]
        #[serde(rename_all = "snake_case")]
        pub enum $name { $($variant),+ }

        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$variant),+];

            pub fn as_str(self) -> &'static str {
                match self { $($name::$variant => $text),+ }
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl FromStr for $name {
            type Err = CoreError;

            fn from_str(s: &str) -> Result<Self, Self::Err> {
                $name::ALL
                    .iter()
                    .copied()
                    .find(|value| value.as_str() == s)
                    .ok_or_else(|| CoreError::UnknownValue(s.to_owned()))
            }
        }
    };
}

string_enum!(TaskStatus {
    Todo => "todo",
    InProgress => "in_progress",
    Done => "done",
    Cancelled => "cancelled",
});

string_enum!(Priority {
    Low => "low",
    Medium => "medium",
    High => "high",
    Urgent => "urgent",
});

/// Parses a `YYYY-MM-DD` due date.
pub fn parse_due_date(text: &str) -> Result<time::Date, CoreError> {
    let invalid = || CoreError::InvalidDate(text.to_owned());
    let mut parts = text.trim().split('-').map(str::parse::<i32>);
    let (Some(Ok(year)), Some(Ok(month)), Some(Ok(day)), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(invalid());
    };
    let month = u8::try_from(month)
        .ok()
        .and_then(|month| time::Month::try_from(month).ok())
        .ok_or_else(invalid)?;
    let day = u8::try_from(day).map_err(|_| invalid())?;
    time::Date::from_calendar_date(year, month, day).map_err(|_| invalid())
}

impl TaskStatus {
    /// Done and cancelled tasks are closed: they leave the "to do" lists.
    pub fn is_closed(self) -> bool {
        matches!(self, TaskStatus::Done | TaskStatus::Cancelled)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_round_trip_through_their_string_form() {
        for status in TaskStatus::ALL {
            assert_eq!(status.as_str().parse::<TaskStatus>(), Ok(*status));
        }
        for priority in Priority::ALL {
            assert_eq!(priority.as_str().parse::<Priority>(), Ok(*priority));
        }
        assert_eq!(
            "later".parse::<TaskStatus>(),
            Err(CoreError::UnknownValue("later".into()))
        );
    }

    #[test]
    fn parses_iso_dates_and_rejects_the_rest() {
        assert_eq!(
            parse_due_date("2026-12-08").map(|d| d.to_string()),
            Ok("2026-12-08".into())
        );
        for bad in [
            "2026-13-01",
            "2026-02-30",
            "08.12.2026",
            "2026-12",
            "2026-12-08-1",
            "",
        ] {
            assert!(parse_due_date(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn assignees_are_trimmed_deduplicated_and_survive_storage() {
        let names = normalize_assignees(&[" Maya ", "", "maya", "Sam"]);
        assert_eq!(names, ["Maya", "Sam"]);
        assert_eq!(split_assignees(&join_assignees(&names)), names);
        assert!(split_assignees("").is_empty());
    }

    #[test]
    fn only_done_and_cancelled_are_closed() {
        assert!(TaskStatus::Done.is_closed());
        assert!(TaskStatus::Cancelled.is_closed());
        assert!(!TaskStatus::Todo.is_closed());
        assert!(!TaskStatus::InProgress.is_closed());
    }
}
