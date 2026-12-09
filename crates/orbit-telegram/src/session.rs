//! The session as the keychain keeps it: the home datacenter and its authorization key, which is
//! the credential. Peers and update state are rebuilt after each launch, which keeps the entry
//! small enough for every keychain (Windows caps a credential at 2560 bytes).

use grammers_session::storages::MemorySession;
use grammers_session::types::DcOption;
use grammers_session::{Session, SessionData};
use serde::{Deserialize, Serialize};

use crate::TelegramError;

#[derive(Serialize, Deserialize)]
struct Saved {
    home_dc: i32,
    dc: DcOption,
}

/// The session's credential as text, or `Session` while the home datacenter has no key yet.
pub fn export(session: &MemorySession) -> Result<String, TelegramError> {
    let home_dc = session.home_dc_id().map_err(|_| TelegramError::Session)?;
    let dc = session
        .dc_option(home_dc)
        .map_err(|_| TelegramError::Session)?
        .filter(|dc| dc.auth_key.is_some())
        .ok_or(TelegramError::Session)?;
    serde_json::to_string(&Saved { home_dc, dc }).map_err(|_| TelegramError::Session)
}

/// A session from what `export` gave; `None` starts a fresh one, as before signing in.
pub fn import(saved: Option<&str>) -> Result<MemorySession, TelegramError> {
    let mut data = SessionData::default();
    if let Some(saved) = saved {
        let saved: Saved = serde_json::from_str(saved).map_err(|_| TelegramError::Session)?;
        data.home_dc = saved.home_dc;
        data.dc_options.insert(saved.dc.id, saved.dc);
    }
    Ok(MemorySession::from(data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_session_survives_the_round_trip_through_text() {
        let session = import(None).unwrap();
        let mut dc = session.dc_option(4).unwrap().unwrap();
        dc.auth_key = Some([7; 256]);
        session.set_dc_option(&dc).await.unwrap();
        session.set_home_dc_id(4).await.unwrap();

        let restored = import(Some(&export(&session).unwrap())).unwrap();

        assert_eq!(restored.home_dc_id().unwrap(), 4);
        assert_eq!(restored.dc_option(4).unwrap(), Some(dc));
        // The other datacenters keep their known addresses, without a key.
        assert_eq!(restored.dc_option(2).unwrap().unwrap().auth_key, None);
    }

    #[test]
    fn a_session_without_a_key_is_not_exported() {
        let fresh = import(None).unwrap();
        assert!(matches!(export(&fresh), Err(TelegramError::Session)));
    }

    #[test]
    fn a_damaged_entry_is_an_error_not_a_fresh_session() {
        assert!(matches!(import(Some("{")), Err(TelegramError::Session)));
    }

    #[tokio::test]
    async fn the_exported_session_fits_a_windows_credential() {
        let session = import(None).unwrap();
        let mut dc = session.dc_option(2).unwrap().unwrap();
        dc.auth_key = Some([255; 256]);
        session.set_dc_option(&dc).await.unwrap();
        session.set_home_dc_id(2).await.unwrap();
        assert!(export(&session).unwrap().len() < 1280);
    }
}
