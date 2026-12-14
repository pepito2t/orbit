//! Secrets (mail passwords, Google refresh tokens and client secret): the OS keychain in the
//! app, memory in tests and scripted runs. Keys: an account id, or a fixed name.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

const SERVICE: &str = "dev.orbit.workspace.mail";
/// The keychain item holding every secret on macOS (ADR 0048); no per-secret key looks like it.
const VAULT_KEY: &str = "orbit:vault";
/// Read once at launch to raise the keychain prompt early; never stored.
pub const WARM_UP_KEY: &str = "orbit:warm-up";

#[derive(Debug, thiserror::Error)]
#[error("keychain: {0}")]
pub struct SecretError(String);

impl SecretError {
    pub fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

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
        let entry = Self::entry(key)?;
        #[cfg(windows)]
        let read = entry
            .get_secret()
            .map(|blob| credential_blob::decode(&blob));
        #[cfg(not(windows))]
        let read = entry.get_password().map(Ok);
        match read {
            Ok(secret) => secret.map(Some),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(SecretError(error.to_string())),
        }
    }

    fn set(&self, key: &str, secret: &str) -> Result<(), SecretError> {
        let entry = Self::entry(key)?;
        #[cfg(windows)]
        let written = entry.set_secret(&credential_blob::encode(secret));
        #[cfg(not(windows))]
        let written = entry.set_password(secret);
        written.map_err(|error| SecretError(error.to_string()))
    }

    fn delete(&self, key: &str) -> Result<(), SecretError> {
        match Self::entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(SecretError(error.to_string())),
        }
    }
}

/// A Windows credential holds 2560 bytes, which keyring fills with UTF-16 (two bytes a
/// character): a few Trello accounts outgrow it. A longer secret is written as UTF-8 padded to
/// an odd length, which UTF-16 never has, so items written either way read back.
#[cfg(any(windows, test))]
mod credential_blob {
    use super::SecretError;

    const UTF16_LIMIT: usize = 2560;

    pub(super) fn encode(secret: &str) -> Vec<u8> {
        let utf16: Vec<u8> = secret.encode_utf16().flat_map(u16::to_le_bytes).collect();
        if utf16.len() <= UTF16_LIMIT {
            return utf16;
        }
        let mut utf8 = secret.as_bytes().to_vec();
        if utf8.len().is_multiple_of(2) {
            utf8.push(0);
        }
        utf8
    }

    pub(super) fn decode(blob: &[u8]) -> Result<String, SecretError> {
        if blob.len() % 2 == 1 {
            let text = blob.strip_suffix(&[0]).unwrap_or(blob);
            return String::from_utf8(text.to_vec())
                .map_err(|_| SecretError::new("credential is not UTF-8"));
        }
        let units: Vec<u16> = blob
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_le_bytes(*pair))
            .collect();
        String::from_utf16(&units).map_err(|_| SecretError::new("credential is not UTF-16"))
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

/// Every secret in one keychain item, a JSON map, read once on first use (ADR 0048). An ad-hoc
/// signed update is a new app for macOS, which asks once per item it reads: one item, one prompt.
/// Secrets still in their own item from older versions move in the first time they are read.
pub struct Vault<S> {
    keychain: S,
    state: Mutex<VaultState>,
}

#[derive(Default)]
struct VaultState {
    /// `None` until the item is read: a refused read is asked again, never taken for empty.
    secrets: Option<HashMap<String, String>>,
    /// Keys known to have no item of their own, so a missing secret is looked up once.
    no_legacy_item: HashSet<String>,
}

impl<S: Secrets> Vault<S> {
    pub fn new(keychain: S) -> Self {
        Self {
            keychain,
            state: Mutex::new(VaultState::default()),
        }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, VaultState>, SecretError> {
        self.state
            .lock()
            .map_err(|_| SecretError("secret vault poisoned".into()))
    }

    fn read(&self) -> Result<HashMap<String, String>, SecretError> {
        match self.keychain.get(VAULT_KEY)? {
            Some(json) => serde_json::from_str(&json)
                .map_err(|error| SecretError(format!("unreadable secret vault: {error}"))),
            None => Ok(HashMap::new()),
        }
    }

    /// The map, read from the keychain the first time. Takes the field rather than the whole
    /// state so the caller can still borrow `no_legacy_item` mutably beside it.
    fn loaded<'a>(
        &self,
        slot: &'a mut Option<HashMap<String, String>>,
    ) -> Result<&'a mut HashMap<String, String>, SecretError> {
        let secrets = match slot.take() {
            Some(secrets) => secrets,
            None => self.read()?,
        };
        Ok(slot.insert(secrets))
    }

    /// Writes `next`; callers make it the map in memory only then, so a failed write changes
    /// nothing.
    fn save(&self, next: &HashMap<String, String>) -> Result<(), SecretError> {
        let json = serde_json::to_string(next)
            .map_err(|error| SecretError(format!("cannot encode the secret vault: {error}")))?;
        self.keychain.set(VAULT_KEY, &json)
    }
}

impl<S: Secrets> Secrets for Vault<S> {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
        // The lock is held across keychain reads: two syncs starting together must not each
        // raise the same password prompt.
        let mut state = self.lock()?;
        let VaultState {
            secrets,
            no_legacy_item,
        } = &mut *state;
        let secrets = self.loaded(secrets)?;
        if let Some(secret) = secrets.get(key) {
            return Ok(Some(secret.clone()));
        }
        if no_legacy_item.contains(key) {
            return Ok(None);
        }
        // A refused read returns the error and keeps the old item, to be asked again.
        let Some(secret) = self.keychain.get(key)? else {
            no_legacy_item.insert(key.to_owned());
            return Ok(None);
        };
        let mut next = secrets.clone();
        next.insert(key.to_owned(), secret.clone());
        match self.save(&next) {
            // The old item goes only once the vault holds its secret.
            Ok(()) => {
                *secrets = next;
                if let Err(error) = self.keychain.delete(key) {
                    tracing::warn!(%error, "cannot remove a secret's old keychain item");
                }
            }
            Err(error) => {
                tracing::warn!(%error, "secret kept in its old keychain item, moved next time");
            }
        }
        Ok(Some(secret))
    }

    // `set` and `delete` start from the item as it is now, not the copy in memory: another
    // Orbit (a dev build beside the app) may have changed it since.
    fn set(&self, key: &str, secret: &str) -> Result<(), SecretError> {
        let mut state = self.lock()?;
        let mut next = self.read()?;
        next.insert(key.to_owned(), secret.to_owned());
        self.save(&next)?;
        state.secrets = Some(next);
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<(), SecretError> {
        let mut state = self.lock()?;
        let mut next = self.read()?;
        // An old item left behind would bring the secret back on the next read.
        self.keychain.delete(key)?;
        state.no_legacy_item.insert(key.to_owned());
        if next.remove(key).is_none() {
            state.secrets = Some(next);
            return Ok(());
        }
        self.save(&next)?;
        state.secrets = Some(next);
        Ok(())
    }
}

/// Keeps keychain calls off the async runtime's worker threads: behind a macOS password prompt
/// a read (and every caller waiting on the vault's lock) can block for minutes, and the async
/// commands of the window would stall with it.
pub struct OffWorker<S>(pub S);

impl<S: Secrets> OffWorker<S> {
    fn run<T>(&self, call: impl FnOnce(&S) -> T) -> T {
        use tokio::runtime::{Handle, RuntimeFlavor};
        // `block_in_place` hands this worker's other tasks to a new thread while it blocks; a
        // current-thread runtime has none to hand them to, and panics instead.
        match Handle::try_current() {
            Ok(handle) if handle.runtime_flavor() == RuntimeFlavor::MultiThread => {
                tokio::task::block_in_place(|| call(&self.0))
            }
            _ => call(&self.0),
        }
    }
}

impl<S: Secrets> Secrets for OffWorker<S> {
    fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
        self.run(|secrets| secrets.get(key))
    }

    fn set(&self, key: &str, secret: &str) -> Result<(), SecretError> {
        self.run(|secrets| secrets.set(key, secret))
    }

    fn delete(&self, key: &str) -> Result<(), SecretError> {
        self.run(|secrets| secrets.delete(key))
    }
}

pub fn from_env() -> Box<dyn Secrets> {
    if std::env::var("ORBIT_SECRETS").is_ok_and(|value| value == "memory") {
        tracing::info!("mail passwords kept in memory (ORBIT_SECRETS=memory)");
        Box::new(MemorySecrets::default())
    } else if cfg!(target_os = "macos") {
        Box::new(OffWorker(Vault::new(Keychain)))
    } else {
        // Windows caps a credential at 2560 bytes, too small for every secret together, and
        // neither Windows nor Linux asks again per item after an update (ADR 0048).
        Box::new(OffWorker(CachedSecrets::new(Keychain)))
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

    /// A keychain that refuses reads or writes of the keys put in `refused`.
    #[derive(Default)]
    struct FakeKeychain {
        store: MemorySecrets,
        refused: Mutex<HashSet<String>>,
    }

    impl FakeKeychain {
        fn refuse(&self, key: &str, refused: bool) {
            let mut keys = self.refused.lock().unwrap();
            if refused {
                keys.insert(key.to_owned());
            } else {
                keys.remove(key);
            }
        }

        fn check(&self, key: &str) -> Result<(), SecretError> {
            if self.refused.lock().unwrap().contains(key) {
                return Err(SecretError("denied".into()));
            }
            Ok(())
        }

        fn vault(&self) -> HashMap<String, String> {
            self.store
                .get(VAULT_KEY)
                .unwrap()
                .map(|json| serde_json::from_str(&json).unwrap())
                .unwrap_or_default()
        }
    }

    impl Secrets for FakeKeychain {
        fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
            self.check(key)?;
            self.store.get(key)
        }

        fn set(&self, key: &str, secret: &str) -> Result<(), SecretError> {
            self.check(key)?;
            self.store.set(key, secret)
        }

        fn delete(&self, key: &str) -> Result<(), SecretError> {
            self.check(key)?;
            self.store.delete(key)
        }
    }

    #[test]
    fn the_vault_keeps_every_secret_in_one_item() {
        let vault = Vault::new(FakeKeychain::default());

        vault.set("a", "1").unwrap();
        vault.set("b", "2").unwrap();
        vault.delete("a").unwrap();

        assert_eq!(vault.get("a").unwrap(), None);
        assert_eq!(vault.get("b").unwrap().as_deref(), Some("2"));
        assert_eq!(vault.keychain.store.get("b").unwrap(), None);
        let stored = vault.keychain.vault();
        assert_eq!(stored, HashMap::from([("b".into(), "2".into())]));

        let reopened = Vault::new(vault.keychain);
        assert_eq!(reopened.get("b").unwrap().as_deref(), Some("2"));
    }

    #[test]
    fn an_old_item_moves_into_the_vault_then_is_removed() {
        let keychain = FakeKeychain::default();
        keychain.store.set("account", "hunter2").unwrap();
        let vault = Vault::new(keychain);

        assert_eq!(vault.get("account").unwrap().as_deref(), Some("hunter2"));

        assert_eq!(vault.keychain.vault()["account"], "hunter2");
        assert_eq!(vault.keychain.store.get("account").unwrap(), None);
    }

    #[test]
    fn an_old_item_stays_when_it_or_the_vault_cannot_be_read() {
        let keychain = FakeKeychain::default();
        keychain.store.set("account", "hunter2").unwrap();
        keychain.refuse("account", true);
        let vault = Vault::new(keychain);

        assert!(vault.get("account").is_err());
        assert_eq!(
            vault.keychain.store.get("account").unwrap().as_deref(),
            Some("hunter2")
        );

        vault.keychain.refuse("account", false);
        vault.keychain.refuse(VAULT_KEY, true);
        let vault = Vault::new(vault.keychain);
        assert!(
            vault.get("account").is_err(),
            "the vault itself is unreadable"
        );
        assert_eq!(
            vault.keychain.store.get("account").unwrap().as_deref(),
            Some("hunter2")
        );
    }

    #[test]
    fn a_failed_vault_write_keeps_the_old_item_and_the_next_read_moves_it() {
        let keychain = FakeKeychain::default();
        keychain.store.set("account", "hunter2").unwrap();
        let vault = Vault::new(keychain);
        vault.get("missing").unwrap();

        vault.keychain.refuse(VAULT_KEY, true);
        assert_eq!(vault.get("account").unwrap().as_deref(), Some("hunter2"));
        vault.keychain.refuse(VAULT_KEY, false);
        assert_eq!(
            vault.keychain.store.get("account").unwrap().as_deref(),
            Some("hunter2")
        );
        assert!(vault.keychain.vault().is_empty());

        assert_eq!(vault.get("account").unwrap().as_deref(), Some("hunter2"));
        assert_eq!(vault.keychain.vault()["account"], "hunter2");
        assert_eq!(vault.keychain.store.get("account").unwrap(), None);
    }

    #[test]
    fn a_deleted_secret_does_not_come_back_from_its_old_item() {
        let keychain = FakeKeychain::default();
        keychain.store.set("account", "hunter2").unwrap();
        let vault = Vault::new(keychain);

        vault.delete("account").unwrap();

        assert_eq!(vault.get("account").unwrap(), None);
        assert_eq!(Vault::new(vault.keychain).get("account").unwrap(), None);
    }

    impl Secrets for std::sync::Arc<FakeKeychain> {
        fn get(&self, key: &str) -> Result<Option<String>, SecretError> {
            self.as_ref().get(key)
        }

        fn set(&self, key: &str, secret: &str) -> Result<(), SecretError> {
            self.as_ref().set(key, secret)
        }

        fn delete(&self, key: &str) -> Result<(), SecretError> {
            self.as_ref().delete(key)
        }
    }

    #[test]
    fn two_apps_sharing_the_keychain_keep_each_others_changes() {
        let keychain = std::sync::Arc::new(FakeKeychain::default());
        let first = Vault::new(keychain.clone());
        let second = Vault::new(keychain.clone());
        first.set("token", "old").unwrap();
        first.set("gone", "1").unwrap();
        assert_eq!(second.get("token").unwrap().as_deref(), Some("old"));

        first.set("token", "rotated").unwrap();
        first.set("account", "added").unwrap();
        second.set("other", "2").unwrap();
        second.delete("gone").unwrap();

        assert_eq!(
            keychain.vault(),
            HashMap::from([
                ("token".into(), "rotated".into()),
                ("account".into(), "added".into()),
                ("other".into(), "2".into()),
            ])
        );
        assert_eq!(second.get("token").unwrap().as_deref(), Some("rotated"));
    }

    #[test]
    fn a_refused_write_keeps_the_secrets_in_memory() {
        let vault = Vault::new(FakeKeychain::default());
        vault.set("a", "1").unwrap();

        vault.keychain.refuse(VAULT_KEY, true);
        assert!(vault.set("b", "2").is_err());
        assert!(vault.delete("a").is_err());

        assert_eq!(vault.get("a").unwrap().as_deref(), Some("1"));
        assert_eq!(vault.get("b").unwrap(), None);
    }

    #[test]
    fn concurrent_writes_lose_no_key() {
        let vault = std::sync::Arc::new(Vault::new(FakeKeychain::default()));

        let writers: Vec<_> = (0..16)
            .map(|index| {
                let vault = vault.clone();
                std::thread::spawn(move || vault.set(&format!("key{index}"), "secret").unwrap())
            })
            .collect();
        for writer in writers {
            writer.join().unwrap();
        }

        assert_eq!(vault.keychain.vault().len(), 16);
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

    /// A keychain read that waits for a password prompt answered by another task.
    struct Prompt {
        shown: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
        answer: Mutex<std::sync::mpsc::Receiver<()>>,
    }

    impl Secrets for Prompt {
        fn get(&self, _key: &str) -> Result<Option<String>, SecretError> {
            if let Some(shown) = self.shown.lock().unwrap().take() {
                let _ = shown.send(());
            }
            self.answer
                .lock()
                .unwrap()
                .recv_timeout(std::time::Duration::from_secs(5))
                .map(|()| Some("secret".into()))
                .map_err(|_| SecretError("prompt never answered".into()))
        }

        fn set(&self, _key: &str, _secret: &str) -> Result<(), SecretError> {
            Ok(())
        }

        fn delete(&self, _key: &str) -> Result<(), SecretError> {
            Ok(())
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn a_read_waiting_for_a_prompt_leaves_the_runtime_running() {
        let (shown_tx, shown_rx) = tokio::sync::oneshot::channel();
        let (answer_tx, answer_rx) = std::sync::mpsc::channel();
        let secrets = std::sync::Arc::new(OffWorker(Prompt {
            shown: Mutex::new(Some(shown_tx)),
            answer: Mutex::new(answer_rx),
        }));
        let user = tokio::spawn(async move {
            if shown_rx.await.is_ok() {
                let _ = answer_tx.send(());
            }
        });

        let read = tokio::spawn(async move { secrets.get("key") });

        assert_eq!(read.await.unwrap().unwrap().as_deref(), Some("secret"));
        user.await.unwrap();
    }

    #[tokio::test]
    async fn a_current_thread_runtime_reads_in_place() {
        let secrets = OffWorker(MemorySecrets::default());
        secrets.set("key", "value").unwrap();
        assert_eq!(secrets.get("key").unwrap().as_deref(), Some("value"));
    }

    #[test]
    fn a_windows_credential_reads_back_short_or_long_and_old_items_still_read() {
        use credential_blob::{decode, encode};
        let short = "pässwörd";
        let old_item: Vec<u8> = short.encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(encode(short), old_item);
        assert_eq!(decode(&old_item).unwrap(), short);

        // Six Trello accounts: past 1280 characters, the most UTF-16 holds.
        for long in ["a".repeat(1281), format!("{}é", "a".repeat(1300))] {
            let blob = encode(&long);
            assert!(blob.len() <= 2560 && blob.len() % 2 == 1, "{}", blob.len());
            assert_eq!(decode(&blob).unwrap(), long);
        }
    }
}
