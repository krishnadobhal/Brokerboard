//! Saved clusters: metadata in `<dir>/clusters.json`, passwords only in the OS keychain.
use crate::kafka::SaslMechanism;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SavedSecurity {
    Plaintext,
    Ssl,
    SaslPlaintext,
    SaslSsl,
}

/// No password field on purpose: it can't leak into the JSON file.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedCluster {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub bootstrap_servers: String,
    pub security: SavedSecurity,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mechanism: Option<SaslMechanism>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
}

/// Where passwords live. The app uses [`Keychain`]; tests use [`MemSecrets`].
pub trait Secrets {
    fn set(&self, id: &str, password: &str) -> Result<()>;
    fn get(&self, id: &str) -> Result<Option<String>>;
    /// Missing entry is not an error.
    fn delete(&self, id: &str) -> Result<()>;
}

pub struct Keychain;

const SERVICE: &str = "kafka-visualizer";

impl Secrets for Keychain {
    fn set(&self, id: &str, password: &str) -> Result<()> {
        // Step 1: open keychain entry for id
        // Step 2: store password in OS keychain
        Ok(keyring::Entry::new(SERVICE, id)?.set_password(password)?)
    }
    fn get(&self, id: &str) -> Result<Option<String>> {
        // Step 1: open keychain entry, read password
        // Step 2: missing entry becomes None
        match keyring::Entry::new(SERVICE, id)?.get_password() {
            Ok(p) => Ok(Some(p)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    fn delete(&self, id: &str) -> Result<()> {
        // Step 1: open keychain entry, delete it
        // Step 2: already missing is fine
        match keyring::Entry::new(SERVICE, id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

#[derive(Default)]
pub struct MemSecrets(Mutex<HashMap<String, String>>);

impl Secrets for MemSecrets {
    fn set(&self, id: &str, password: &str) -> Result<()> {
        // Step 1: lock the in-memory map
        // Step 2: insert id and password
        self.0.lock().unwrap().insert(id.into(), password.into());
        Ok(())
    }
    fn get(&self, id: &str) -> Result<Option<String>> {
        // Step 1: lock the in-memory map
        // Step 2: return copy of password, if any
        Ok(self.0.lock().unwrap().get(id).cloned())
    }
    fn delete(&self, id: &str) -> Result<()> {
        // Step 1: lock the in-memory map
        // Step 2: remove id's password
        self.0.lock().unwrap().remove(id);
        Ok(())
    }
}

fn file(dir: &Path) -> std::path::PathBuf {
    // Step 1: join dir with clusters.json
    dir.join("clusters.json")
}

pub fn list(dir: &Path) -> Result<Vec<SavedCluster>> {
    // Step 1: read clusters.json as text
    // Step 2: parse JSON into cluster list
    // Step 3: missing file means empty list
    match std::fs::read_to_string(file(dir)) {
        Ok(t) => Ok(serde_json::from_str(&t)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.into()),
    }
}

fn write(dir: &Path, all: &[SavedCluster]) -> Result<()> {
    // Step 1: create folder if missing
    std::fs::create_dir_all(dir)?;
    // Step 2: write list as pretty JSON
    Ok(std::fs::write(
        file(dir),
        serde_json::to_string_pretty(all)?,
    )?)
}

/// The saved cluster with this id, if any.
fn find<'a>(all: &'a mut [SavedCluster], id: &str) -> Option<&'a mut SavedCluster> {
    all.iter_mut().find(|c| c.id == id)
}

/// Insert, or update in place when `c.id` exists. An empty id gets a fresh one.
/// `password` None or "" keeps whatever is already in the keychain.
pub fn save(
    dir: &Path,
    keys: &dyn Secrets,
    mut c: SavedCluster,
    password: Option<&str>,
) -> Result<SavedCluster> {
    // Step 1: empty id gets time-based id
    if c.id.is_empty() {
        let ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_millis();
        c.id = format!("c{ms:x}");
    }
    // Step 2: load list, update or append
    let mut all = list(dir)?;
    match find(&mut all, &c.id) {
        Some(x) => *x = c.clone(),
        None => all.push(c.clone()),
    }
    // Step 3: non-empty password goes to keychain
    if let Some(p) = password.filter(|p| !p.is_empty()) {
        keys.set(&c.id, p)?;
    }
    // Step 4: write list, return saved cluster
    write(dir, &all)?;
    Ok(c)
}

pub fn delete(dir: &Path, keys: &dyn Secrets, id: &str) -> Result<()> {
    // Step 1: load saved clusters
    let mut all = list(dir)?;
    // Step 2: drop the cluster with this id
    all.retain(|c| c.id != id);
    // Step 3: write list back to file
    write(dir, &all)?;
    // Step 4: delete its keychain password
    keys.delete(id)
}

/// Delete every saved cluster's password from `keys`; clusters stay. Returns how many passwords existed.
pub fn clear_passwords(dir: &Path, keys: &dyn Secrets) -> Result<usize> {
    // Step 1: start a deleted-password counter
    let mut n = 0;
    // Step 2: loop over every saved cluster
    for c in list(dir)? {
        // Step 3: if password exists, delete, count
        if keys.get(&c.id)?.is_some() {
            keys.delete(&c.id)?;
            n += 1;
        }
    }
    Ok(n)
}

/// App-wide flags in `<dir>/app.json`. Not secret; missing file or field means defaults (writes off).
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct AppFlags {
    allow_writes: bool,
}

pub fn allow_writes(dir: &Path) -> Result<bool> {
    // Step 1: read app.json, missing file means writes off
    match std::fs::read_to_string(dir.join("app.json")) {
        Ok(t) => Ok(serde_json::from_str::<AppFlags>(&t)?.allow_writes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.into()),
    }
}

pub fn set_allow_writes(dir: &Path, allow: bool) -> Result<()> {
    // Step 1: create folder if missing
    std::fs::create_dir_all(dir)?;
    // Step 2: write the flag as pretty JSON to a temp file, then rename, so a crash never leaves a truncated app.json
    let tmp = dir.join(format!("app.json.{}.tmp", std::process::id()));
    std::fs::write(&tmp, serde_json::to_string_pretty(&AppFlags { allow_writes: allow })?)?;
    Ok(std::fs::rename(tmp, dir.join("app.json"))?)
}
