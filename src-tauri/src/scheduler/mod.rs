//! Durable timing helpers used by the manual review queue.
//!
//! P06-T05 stores an absolute UTC instant and the user's IANA timezone label. The queue sender
//! compares only UTC instants; full quiet-hours and recovery policy remain in P05-T10.

use time::{OffsetDateTime, UtcOffset, format_description::well_known::Rfc3339};

use crate::queue::QueueError;

pub const DEFAULT_SCHEDULE_TIMEZONE: &str = "Asia/Ho_Chi_Minh";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScheduleDetails {
    pub scheduled_at: String,
    pub schedule_timezone: String,
}

pub fn validate_schedule(
    scheduled_at: &str,
    schedule_timezone: &str,
    now_ms: i64,
) -> Result<ScheduleDetails, QueueError> {
    if schedule_timezone != DEFAULT_SCHEDULE_TIMEZONE || now_ms < 0 {
        return Err(QueueError::InvalidInput);
    }
    let parsed =
        OffsetDateTime::parse(scheduled_at, &Rfc3339).map_err(|_| QueueError::InvalidInput)?;
    if parsed.offset() != UtcOffset::UTC
        || parsed.unix_timestamp_nanos() <= i128::from(now_ms) * 1_000_000
    {
        return Err(QueueError::InvalidInput);
    }
    let normalized = parsed
        .format(&Rfc3339)
        .map_err(|_| QueueError::InvalidInput)?;
    Ok(ScheduleDetails {
        scheduled_at: normalized,
        schedule_timezone: schedule_timezone.to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_future_utc_instants_only_for_the_supported_calendar_zone() {
        let schedule = validate_schedule("2099-05-01T12:00:00Z", DEFAULT_SCHEDULE_TIMEZONE, 1_000)
            .expect("future UTC schedule should validate");
        assert_eq!(schedule.scheduled_at, "2099-05-01T12:00:00Z");
        assert_eq!(schedule.schedule_timezone, DEFAULT_SCHEDULE_TIMEZONE);
    }

    #[test]
    fn rejects_past_non_utc_and_unapproved_timezone_values() {
        assert!(
            validate_schedule(
                "2020-01-01T00:00:00Z",
                DEFAULT_SCHEDULE_TIMEZONE,
                1_800_000_000_000,
            )
            .is_err()
        );
        assert!(
            validate_schedule(
                "2099-05-01T12:00:00+07:00",
                DEFAULT_SCHEDULE_TIMEZONE,
                1_000
            )
            .is_err()
        );
        assert!(validate_schedule("2099-05-01T12:00:00Z", "UTC", 1_000).is_err());
    }
}
