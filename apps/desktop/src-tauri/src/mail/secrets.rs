//! Secrets (mail passwords, Google refresh tokens and client secret): the OS keychain in the
//! app, memory in tests and scripted runs. Keys: an account id, or a fixed name.

use std::collections::HashMap;
use std::sync::Mutex;

const SERVICE: &str = "dev.orbit.workspace.mail";

#[derive(Debug, thiserror::Error)]
#[error("keychain: {0}")]
pub struct SecretError(String);

pub trait Secrets: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError>;
    fn set(&self, key: &str, secret: &str) -> Result<(), SecretError>;
    fn delete(&self, key: &str) -> Result<(), SecretError>;
}

pub struct Keychain;

impl Keychain {
    fn entry(key: &str) -> Result<keyring::Entry, SecretError> {
        keyring::Entry::new(SERVICE, key).map_err(|error| SecretError(error.to_string()))
    }
}

impl Secrets for Keychain {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
        match Self::entry(key)?.get_password() {
            Ok(password) => Ok(Some(password)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(SecretError(error.to_string())),
        }
    }

    fn set(&self, key: &str, secret: &str) -> Result<(), SecretError> {
        Self::entry(key)?
            .set_password(secret)
            .map_err(|error| SecretError(error.to_string()))
    }

    fn delete(&self, key: &str) -> Result<(), SecretError> {
        match Self::entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(SecretError(error.to_string())),
        }
    }
}

/// Reads each key from the keychain once per launch: on macOS every read of an item the app's
/// signature isn't trusted for asks for the login password, and syncs read every few minutes.
pub struct CachedSecrets<S> {
    inner: S,
    known: Mutex<HashMap<String, Option<String>>>,
}

impl<S: Secrets> CachedSecrets<S> {
    pub fn new(inner: S) -> Self {
        Self {
            inner,
            known: Mutex::new(HashMap::new()),
        }
    }

    fn lock(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, HashMap<String, Option<String>>>, SecretError> {
        self.known
            .lock()
            .map_err(|_| SecretError("secret cache poisoned".into()))
    }
}

impl<S: Secrets> Secrets for CachedSecrets<S> {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
        // The lock is held across the keychain read so that two syncs starting together
        // (mail and calendar share an account) don't each raise the same password prompt.
        let mut known = self.lock()?;
        if let Some(secret) = known.get(key) {
            return Ok(secret.clone());
        }
        let secret = self.inner.get(key)?;
        known.insert(key.to_owned(), secret.clone());
        Ok(secret)
    }

    fn set(&self, key: &str, secret: &str) -> Result<(), SecretError> {
        let mut known = self.lock()?;
        known.remove(key);
        self.inner.set(key, secret)?;
        known.insert(key.to_owned(), Some(secret.to_owned()));
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<(), SecretError> {
        let mut known = self.lock()?;
        known.remove(key);
        self.inner.delete(key)?;
        known.insert(key.to_owned(), None);
        Ok(())
    }
}

/// Forgotten when the app quits. Used when `ORBIT_SECRETS=memory`, so a run on scratch data
/// never touches the user's real keychain (it does not follow `HOME`).
#[derive(Default)]
pub struct MemorySecrets(Mutex<HashMap<String, String>>);

impl MemorySecrets {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, HashMap<String, String>>, SecretError> {
        self.0
            .lock()
            .map_err(|_| SecretError("memory store poisoned".into()))
    }
}

impl Secrets for MemorySecrets {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
        Ok(self.lock()?.get(key).cloned())
    }

    fn set(&self, key: &str, secret: &str) -> Result<(), SecretError> {
        self.lock()?.insert(key.to_owned(), secret.to_owned());
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<(), SecretError> {
        self.lock()?.remove(key);
        Ok(())
    }
}

pub fn from_env() -> Box<dyn Secrets> {
    if std::env::var("ORBIT_SECRETS").is_ok_and(|value| value == "memory") {
        tracing::info!("mail passwords kept in memory (ORBIT_SECRETS=memory)");
        Box::new(MemorySecrets::default())
    } else {
        Box::new(CachedSecrets::new(Keychain))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[derive(Default)]
    struct CountingSecrets {
        store: MemorySecrets,
        reads: AtomicUsize,
        fail: std::sync::atomic::AtomicBool,
    }

    impl Secrets for CountingSecrets {
        fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
            self.reads.fetch_add(1, Ordering::SeqCst);
            if self.fail.load(Ordering::SeqCst) {
                return Err(SecretError("denied".into()));
            }
            self.store.get(key)
        }

        fn set(&self, key: &str, secret: &str) -> Result<(), SecretError> {
            if self.fail.load(Ordering::SeqCst) {
                return Err(SecretError("denied".into()));
            }
            self.store.set(key, secret)
        }

        fn delete(&self, key: &str) -> Result<(), SecretError> {
            self.store.delete(key)
        }
    }

    #[test]
    fn each_key_is_read_from_the_keychain_once() {
        let inner = CountingSecrets::default();
        inner.store.set("account", "hunter2").unwrap();
        let secrets = CachedSecrets::new(inner);

        for _ in 0..5 {
            assert_eq!(secrets.get("account").unwrap().as_deref(), Some("hunter2"));
            assert_eq!(secrets.get("missing").unwrap(), None);
        }

        assert_eq!(secrets.inner.reads.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn writes_and_deletes_are_seen_without_reading_again() {
        let secrets = CachedSecrets::new(CountingSecrets::default());

        secrets.set("account", "new").unwrap();
        assert_eq!(secrets.get("account").unwrap().as_deref(), Some("new"));
        secrets.delete("account").unwrap();
        assert_eq!(secrets.get("account").unwrap(), None);

        assert_eq!(secrets.inner.reads.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_refused_read_is_asked_again_and_a_failed_write_keeps_nothing() {
        let secrets = CachedSecrets::new(CountingSecrets::default());
        secrets.inner.fail.store(true, Ordering::SeqCst);

        assert!(secrets.get("account").is_err());
        assert!(secrets.set("account", "new").is_err());
        assert!(secrets.get("account").is_err());

        assert_eq!(secrets.inner.reads.load(Ordering::SeqCst), 2);
    }
}
