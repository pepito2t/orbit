use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::CoreError;

/// Typed property value, stored as tagged JSON: `{"type":"number","value":3.0}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum PropertyValue {
    Text(String),
    Number(f64),
    Date(
        #[serde(with = "time::serde::rfc3339")]
        #[cfg_attr(feature = "specta", specta(type = String))]
        OffsetDateTime,
    ),
    Select(String),
    Person(Uuid),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Property {
    pub block_id: Uuid,
    pub key: String,
    pub value: PropertyValue,
}

impl Property {
    pub fn new(block_id: Uuid, key: &str, value: PropertyValue) -> Result<Self, CoreError> {
        let key = key.trim();
        if key.is_empty() {
            return Err(CoreError::EmptyPropertyKey);
        }
        Ok(Self {
            block_id,
            key: key.to_owned(),
            value,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_round_trip_through_json() {
        let values = [
            PropertyValue::Text("hello".into()),
            PropertyValue::Number(4.5),
            PropertyValue::Date(OffsetDateTime::now_utc()),
            PropertyValue::Select("high".into()),
            PropertyValue::Person(Uuid::now_v7()),
        ];
        for value in values {
            let json = serde_json::to_string(&value).unwrap();
            assert_eq!(serde_json::from_str::<PropertyValue>(&json).unwrap(), value);
        }
    }

    #[test]
    fn json_shape_is_tagged() {
        let json = serde_json::to_value(PropertyValue::Number(3.0)).unwrap();
        assert_eq!(json, serde_json::json!({"type": "number", "value": 3.0}));
    }

    #[test]
    fn rejects_blank_keys() {
        let result = Property::new(Uuid::now_v7(), " ", PropertyValue::Number(1.0));
        assert_eq!(result, Err(CoreError::EmptyPropertyKey));
    }
}
