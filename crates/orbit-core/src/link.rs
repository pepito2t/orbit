use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::CoreError;

/// A directed @mention from `source` to `target`; read in reverse it is a backlink.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Link {
    pub source: Uuid,
    pub target: Uuid,
    pub context: String,
    #[serde(with = "time::serde::rfc3339")]
    #[cfg_attr(feature = "specta", specta(type = String))]
    pub created_at: OffsetDateTime,
}

impl Link {
    pub fn new(
        source: Uuid,
        target: Uuid,
        context: impl Into<String>,
        now: OffsetDateTime,
    ) -> Result<Self, CoreError> {
        if source == target {
            return Err(CoreError::SelfLink);
        }
        Ok(Self {
            source,
            target,
            context: context.into(),
            created_at: now,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_self_links() {
        let id = Uuid::now_v7();
        assert_eq!(
            Link::new(id, id, "", OffsetDateTime::now_utc()),
            Err(CoreError::SelfLink)
        );
    }

    #[test]
    fn keeps_mention_context() {
        let link = Link::new(
            Uuid::now_v7(),
            Uuid::now_v7(),
            "see @task",
            OffsetDateTime::now_utc(),
        );
        assert_eq!(link.map(|l| l.context), Ok("see @task".to_owned()));
    }
}
