use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::CoreError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Tag {
    pub id: Uuid,
    pub name: String,
    /// Lowercase `#rrggbb`.
    pub color: String,
}

impl Tag {
    pub fn new(name: &str, color: &str) -> Result<Self, CoreError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(CoreError::EmptyTagName);
        }
        Ok(Self {
            id: Uuid::now_v7(),
            name: name.to_owned(),
            color: normalize_color(color)?,
        })
    }
}

fn normalize_color(color: &str) -> Result<String, CoreError> {
    let is_valid = color.len() == 7
        && color.starts_with('#')
        && color[1..].chars().all(|c| c.is_ascii_hexdigit());
    if is_valid {
        Ok(color.to_ascii_lowercase())
    } else {
        Err(CoreError::InvalidColor(color.to_owned()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trims_name_and_lowercases_color() {
        let tag = Tag::new("  urgent ", "#FF00aa").unwrap();
        assert_eq!(tag.name, "urgent");
        assert_eq!(tag.color, "#ff00aa");
    }

    #[test]
    fn rejects_blank_names() {
        assert_eq!(Tag::new("   ", "#000000"), Err(CoreError::EmptyTagName));
    }

    #[test]
    fn rejects_invalid_colors() {
        for color in ["red", "#fff", "#gggggg", "000000", "#0000000", "#ééé"] {
            assert_eq!(
                Tag::new("x", color),
                Err(CoreError::InvalidColor(color.into())),
                "{color}"
            );
        }
    }
}
