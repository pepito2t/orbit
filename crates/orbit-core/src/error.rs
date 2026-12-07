use thiserror::Error;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum CoreError {
    #[error("a block cannot link to itself")]
    SelfLink,
    #[error("tag name cannot be empty")]
    EmptyTagName,
    #[error("invalid tag color `{0}`, expected #rrggbb")]
    InvalidColor(String),
    #[error("property key cannot be empty")]
    EmptyPropertyKey,
    #[error("unknown block kind `{0}`")]
    UnknownBlockKind(String),
    #[error("unknown value `{0}`")]
    UnknownValue(String),
    #[error("invalid date `{0}`, expected YYYY-MM-DD")]
    InvalidDate(String),
    #[error("title cannot be empty")]
    EmptyTitle,
}
