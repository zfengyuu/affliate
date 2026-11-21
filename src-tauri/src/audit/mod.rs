//! Minimal, privacy-filtered audit timeline and explicit health observations.
//!
//! This module writes only through the app-owned SQLite pool. It never creates health signals
//! automatically: a row exists only after a component reports an observation.

mod store;
mod types;

pub use store::{AuditStore, HealthStore};
pub use types::{
    ActivityEvent, AuditError, AuditQuery, HealthComponent, HealthRecord, HealthStatus,
    HealthUpdate, HistoryDetail, HistoryExport, HistoryFilters, HistoryQuery, HistoryRecord,
    NewActivityEvent,
};

#[cfg(test)]
mod tests;
