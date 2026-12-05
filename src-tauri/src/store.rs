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
        Ok(keyring::Entry::new(SERVICE, id)?.set_password(password)?)
    }
    fn get(&self, id: &str) -> Result<Option<String>> {
        match keyring::Entry::new(SERVICE, id)?.get_password() {
            Ok(p) => Ok(Some(p)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
    fn delete(&self, id: &str) -> Result<()> {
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
        self.0.lock().unwrap().insert(id.into(), password.into());
        Ok(())
    }
    fn get(&self, id: &str) -> Result<Option<String>> {
        Ok(self.0.lock().unwrap().get(id).cloned())
    }
    fn delete(&self, id: &str) -> Result<()> {
        self.0.lock().unwrap().remove(id);
        Ok(())
    }
}

fn file(dir: &Path) -> std::path::PathBuf {
    dir.join("clusters.json")
}

pub fn list(dir: &Path) -> Result<Vec<SavedCluster>> {
    match std::fs::read_to_string(file(dir)) {
        Ok(t) => Ok(serde_json::from_str(&t)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.into()),
    }
}

fn write(dir: &Path, all: &[SavedCluster]) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    Ok(std::fs::write(
        file(dir),
        serde_json::to_string_pretty(all)?,
    )?)
}

/// Insert, or update in place when `c.id` exists. An empty id gets a fresh one.
/// `password` None or "" keeps whatever is already in the keychain.
pub fn save(
    dir: &Path,
    keys: &dyn Secrets,
    mut c: SavedCluster,
    password: Option<&str>,
) -> Result<SavedCluster> {
    if c.id.is_empty() {
        let ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_millis();
        c.id = format!("c{ms:x}");
    }
    let mut all = list(dir)?;
    match all.iter_mut().find(|x| x.id == c.id) {
        Some(x) => *x = c.clone(),
        None => all.push(c.clone()),
    }
    if let Some(p) = password.filter(|p| !p.is_empty()) {
        keys.set(&c.id, p)?;
    }
    write(dir, &all)?;
    Ok(c)
}

pub fn delete(dir: &Path, keys: &dyn Secrets, id: &str) -> Result<()> {
    let mut all = list(dir)?;
    all.retain(|c| c.id != id);
    write(dir, &all)?;
    keys.delete(id)
}

/// Delete every saved cluster's password from `keys`; clusters stay. Returns how many passwords existed.
pub fn clear_passwords(dir: &Path, keys: &dyn Secrets) -> Result<usize> {
    let mut n = 0;
    for c in list(dir)? {
        if keys.get(&c.id)?.is_some() {
            keys.delete(&c.id)?;
            n += 1;
        }
    }
    Ok(n)
}
