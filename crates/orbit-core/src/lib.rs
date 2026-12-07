//! Pure domain model of Orbit: no I/O, no runtime. Adapters implement [`ports`].

mod block;
mod error;
mod link;
pub mod ports;
mod property;
mod tag;

pub use block::{Block, BlockKind};
pub use error::CoreError;
pub use link::Link;
pub use property::{Property, PropertyValue};
pub use tag::Tag;

pub use chrono::{DateTime, Utc};
pub use uuid::Uuid;
