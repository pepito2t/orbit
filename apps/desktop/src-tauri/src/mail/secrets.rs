//! Mail passwords: the OS keychain in the app, memory in tests and scripted runs.

use std::collections::HashMap;
use std::sync::Mutex;

use orbit_core::Uuid;

const SERVICE: &str = "dev.orbit.workspace.mail";

#[derive(Debug, thiserror::Error)]
#[error("keychain: {0}")]
pub struct SecretError(String);

pub trait Secrets: Send + Sync {
    fn get(&self, account: Uuid) -> Result<Option<String>, SecretError>;
    fn set(&self, account: Uuid, password: &str) -> Result<(), SecretError>;
    fn delete(&self, account: Uuid) -> Result<(), SecretError>;
}

pub struct Keychain;

impl Keychain {
    fn entry(account: Uuid) -> Result<keyring::Entry, SecretError> {
        keyring::Entry::new(SERVICE, &account.to_string())
            .map_err(|error| SecretError(error.to_string()))
    }
}

impl Secrets for Keychain {
    fn get(&self, account: Uuid) -> Result<Option<String>, SecretError> {
        match Self::entry(account)?.get_password() {
            Ok(password) => Ok(Some(password)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(SecretError(error.to_string())),
        }
    }

    fn set(&self, account: Uuid, password: &str) -> Result<(), SecretError> {
        Self::entry(account)?
            .set_password(password)
            .map_err(|error| SecretError(error.to_string()))
    }

    fn delete(&self, account: Uuid) -> Result<(), SecretError> {
        match Self::entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(SecretError(error.to_string())),
        }
    }
}

/// Forgotten when the app quits. Used when `ORBIT_SECRETS=memory`, so a run on scratch data
/// never touches the user's real keychain (it does not follow `HOME`).
#[derive(Default)]
pub struct MemorySecrets(Mutex<HashMap<Uuid, String>>);

impl MemorySecrets {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, HashMap<Uuid, String>>, SecretError> {
        self.0
            .lock()
            .map_err(|_| SecretError("memory store poisoned".into()))
    }
}

impl Secrets for MemorySecrets {
    fn get(&self, account: Uuid) -> Result<Option<String>, SecretError> {
        Ok(self.lock()?.get(&account).cloned())
    }

    fn set(&self, account: Uuid, password: &str) -> Result<(), SecretError> {
        self.lock()?.insert(account, password.to_owned());
        Ok(())
    }

    fn delete(&self, account: Uuid) -> Result<(), SecretError> {
        self.lock()?.remove(&account);
        Ok(())
    }
}

pub fn from_env() -> Box<dyn Secrets> {
    if std::env::var("ORBIT_SECRETS").is_ok_and(|value| value == "memory") {
        tracing::info!("mail passwords kept in memory (ORBIT_SECRETS=memory)");
        Box::new(MemorySecrets::default())
    } else {
        Box::new(Keychain)
    }
}
