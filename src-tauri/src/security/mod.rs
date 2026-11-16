//! Desktop credential storage and redaction boundaries.

mod redaction;
mod secret_store;

pub use redaction::redact_log_message;
pub use secret_store::{SecretService, SecretStoreError, SecretValue};

#[cfg(test)]
mod tests;
