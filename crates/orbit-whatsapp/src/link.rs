//! Linking Orbit as a device of the account: the QR codes WhatsApp rotates, the phone-number
//! code, then linked, until the phone unlinks it.

use serde::Serialize;

use crate::WhatsAppEvent;

/// A QR code as dark and light modules, row by row, for the window to draw.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppQr")]
pub struct Qr {
    pub size: u32,
    pub dark: Vec<bool>,
}

impl Qr {
    pub fn encode(payload: &str) -> Option<Qr> {
        let code = qrcode::QrCode::new(payload.as_bytes()).ok()?;
        Some(Qr {
            size: u32::try_from(code.width()).ok()?,
            dark: code
                .to_colors()
                .into_iter()
                .map(|color| color == qrcode::Color::Dark)
                .collect(),
        })
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename = "WhatsAppPairing")]
pub struct Pairing {
    /// `None` until WhatsApp sends the first code, and once they are used up.
    pub qr: Option<Qr>,
    /// The code to type on the phone, after asking for one.
    pub code: Option<String>,
    /// No QR code left: the user has to ask for new ones.
    pub expired: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum Link {
    #[default]
    Off,
    Pairing(Pairing),
    On,
}

impl Link {
    pub fn pairing() -> Link {
        Link::Pairing(Pairing::default())
    }

    /// Follows a pairing event; `true` when something the window shows changed.
    pub fn apply(&mut self, event: &WhatsAppEvent) -> bool {
        match (&mut *self, event) {
            (Link::Pairing(pairing), WhatsAppEvent::Qr(payload)) => {
                pairing.qr = Qr::encode(payload);
                pairing.expired = false;
                true
            }
            (Link::Pairing(pairing), WhatsAppEvent::PairCode(code)) => {
                pairing.code = Some(code.clone());
                true
            }
            (Link::Pairing(pairing), WhatsAppEvent::QrExpired) => {
                pairing.qr = None;
                pairing.expired = true;
                true
            }
            (Link::Pairing(_), WhatsAppEvent::Paired) => {
                *self = Link::On;
                true
            }
            (Link::Pairing(_) | Link::On, WhatsAppEvent::LoggedOut) => {
                *self = Link::Off;
                true
            }
            _ => false,
        }
    }

    pub fn is_on(&self) -> bool {
        *self == Link::On
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairing(link: &Link) -> &Pairing {
        match link {
            Link::Pairing(pairing) => pairing,
            other => panic!("not pairing: {other:?}"),
        }
    }

    #[test]
    fn each_new_qr_code_replaces_the_last_one() {
        let mut link = Link::pairing();
        assert!(link.apply(&WhatsAppEvent::Qr("ref-1,key,identity,secret".into())));
        let first = pairing(&link).qr.clone().unwrap();
        assert!(link.apply(&WhatsAppEvent::Qr("ref-2,key,identity,secret".into())));
        let second = pairing(&link).qr.clone().unwrap();
        assert_ne!(first, second);
        assert_eq!(second.dark.len(), (second.size * second.size) as usize);
    }

    #[test]
    fn used_up_codes_ask_for_new_ones_and_a_new_code_clears_that() {
        let mut link = Link::pairing();
        link.apply(&WhatsAppEvent::Qr("ref-1".into()));
        link.apply(&WhatsAppEvent::QrExpired);
        assert!(pairing(&link).expired);
        assert_eq!(pairing(&link).qr, None);
        link.apply(&WhatsAppEvent::Qr("ref-7".into()));
        assert!(!pairing(&link).expired);
    }

    #[test]
    fn a_phone_code_shows_beside_the_qr_code_until_paired() {
        let mut link = Link::pairing();
        link.apply(&WhatsAppEvent::Qr("ref-1".into()));
        link.apply(&WhatsAppEvent::PairCode("ABCD-EFGH".into()));
        assert_eq!(pairing(&link).code.as_deref(), Some("ABCD-EFGH"));
        assert!(pairing(&link).qr.is_some());
        assert!(link.apply(&WhatsAppEvent::Paired));
        assert!(link.is_on());
    }

    #[test]
    fn unlinked_from_the_phone_means_signed_out() {
        let mut link = Link::On;
        assert!(!link.apply(&WhatsAppEvent::Qr("late".into())));
        assert!(link.apply(&WhatsAppEvent::LoggedOut));
        assert_eq!(link, Link::Off);
    }
}
