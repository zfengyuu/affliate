//! A durable schedule stores a UTC instant and the IANA zone used for quiet hours.

use std::sync::LazyLock;

use jiff::{
    Timestamp,
    tz::{TimeZone, TimeZoneDatabase},
};
use time::{OffsetDateTime, UtcOffset, format_description::well_known::Rfc3339};

use crate::queue::QueueError;

pub const DEFAULT_SCHEDULE_TIMEZONE: &str = "Asia/Ho_Chi_Minh";

static TZDB: LazyLock<TimeZoneDatabase> = LazyLock::new(TimeZoneDatabase::bundled);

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
    let parsed = parse_utc(scheduled_at).ok_or(QueueError::InvalidInput)?;
    if now_ms < 0
        || parsed.unix_timestamp_nanos() <= i128::from(now_ms) * 1_000_000
        || TZDB.get(schedule_timezone).is_err()
    {
        return Err(QueueError::InvalidInput);
    }

    Ok(ScheduleDetails {
        scheduled_at: parsed
            .format(&Rfc3339)
            .map_err(|_| QueueError::InvalidInput)?,
        schedule_timezone: schedule_timezone.to_owned(),
    })
}

pub(crate) fn parse_utc(value: &str) -> Option<OffsetDateTime> {
    let parsed = OffsetDateTime::parse(value, &Rfc3339).ok()?;
    (parsed.offset() == UtcOffset::UTC).then_some(parsed)
}

pub(crate) struct DispatchSchedule {
    due_ns: Option<i128>,
    timezone: TimeZone,
    quiet_hours: Option<(i16, i16)>,
}

impl DispatchSchedule {
    /// Legacy immediate jobs have no stored schedule and use the app's default zone.
    /// A malformed schedule or quiet-hours pair leaves the job ineligible.
    pub(crate) fn from_stored(
        scheduled_at: Option<&str>,
        schedule_timezone: Option<&str>,
        quiet_start: Option<&str>,
        quiet_end: Option<&str>,
    ) -> Option<Self> {
        let (due_ns, timezone) = match (scheduled_at, schedule_timezone) {
            (None, None) => (None, DEFAULT_SCHEDULE_TIMEZONE),
            (Some(at), Some(zone)) => (Some(parse_utc(at)?.unix_timestamp_nanos()), zone),
            _ => return None,
        };
        let quiet_hours = match (quiet_start, quiet_end) {
            (None, None) => None,
            (Some(start), Some(end)) => {
                let start = wall_minute(start)?;
                let end = wall_minute(end)?;
                if start == end {
                    return None;
                }
                Some((start, end))
            }
            _ => return None,
        };
        Some(Self {
            due_ns,
            timezone: TZDB.get(timezone).ok()?,
            quiet_hours,
        })
    }

    pub(crate) fn allows_dispatch(&self, now: OffsetDateTime) -> bool {
        let now_ns = now.unix_timestamp_nanos();
        now_ns >= 0
            && self.due_ns.is_none_or(|due| now_ns >= due)
            && Timestamp::from_nanosecond(now_ns).is_ok_and(|now| !self.is_quiet(now))
    }

    /// Keep the adapter's existing final cutoff within the allowed route window.
    pub(crate) fn limit_dispatch_window(&self, now: OffsetDateTime, end_ms: i64) -> i64 {
        if self.quiet_hours.is_none() {
            return end_ms;
        }
        let mut cursor = Timestamp::from_nanosecond(now.unix_timestamp_nanos())
            .expect("dispatch already checked the timestamp");
        loop {
            let local = cursor.to_zoned(self.timezone.clone());
            let at_ms = cursor.as_millisecond();
            let next_minute =
                at_ms - at_ms.rem_euclid(1_000) + (60 - i64::from(local.second())) * 1_000;
            let next_boundary = self
                .timezone
                .following(cursor)
                .next()
                .map_or(next_minute, |change| {
                    next_minute.min(change.timestamp().as_millisecond())
                });
            if next_boundary >= end_ms {
                return end_ms;
            }
            let Ok(next) = Timestamp::from_millisecond(next_boundary) else {
                return next_boundary;
            };
            if self.is_quiet(next) {
                return next_boundary;
            }
            cursor = next;
        }
    }

    fn is_quiet(&self, now: Timestamp) -> bool {
        let Some((start, end)) = self.quiet_hours else {
            return false;
        };
        // Instant-to-local conversion applies the same rule to both DST folds.
        let local = now.to_zoned(self.timezone.clone());
        let minute = i16::from(local.hour()) * 60 + i16::from(local.minute());
        if start < end {
            (start..end).contains(&minute)
        } else {
            minute >= start || minute < end
        }
    }
}

fn wall_minute(value: &str) -> Option<i16> {
    let [h1, h2, b':', m1, m2] = value.as_bytes() else {
        return None;
    };
    if ![h1, h2, m1, m2].into_iter().all(u8::is_ascii_digit) {
        return None;
    }
    let hour = i16::from(h1 - b'0') * 10 + i16::from(h2 - b'0');
    let minute = i16::from(m1 - b'0') * 10 + i16::from(m2 - b'0');
    (hour < 24 && minute < 60).then_some(hour * 60 + minute)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn epoch_ms(instant: &str) -> i64 {
        instant.parse::<Timestamp>().unwrap().as_millisecond()
    }

    fn at(value: &str) -> OffsetDateTime {
        parse_utc(value).unwrap()
    }

    #[test]
    fn accepts_future_utc_and_preserves_the_users_iana_zone() {
        for zone in [
            DEFAULT_SCHEDULE_TIMEZONE,
            "America/New_York",
            "Asia/Kathmandu",
            "UTC",
        ] {
            let schedule = validate_schedule("2099-05-01T12:00:00+00:00", zone, 1_000).unwrap();
            assert_eq!(schedule.scheduled_at, "2099-05-01T12:00:00Z");
            assert_eq!(schedule.schedule_timezone, zone);
        }
    }

    #[test]
    fn rejects_invalid_zones_non_utc_and_non_future_instants() {
        assert!(validate_schedule("2099-05-01T12:00:00Z", "Invalid/Zone", 1_000).is_err());
        assert!(validate_schedule("2099-05-01T12:00:00+07:00", "UTC", 1_000).is_err());
        let now = epoch_ms("2026-12-03T10:30:00Z");
        assert!(validate_schedule("2026-12-03T10:30:00Z", "UTC", now).is_err());
        assert!(validate_schedule("2026-12-03T10:29:59Z", "UTC", now).is_err());
        assert!(validate_schedule("2026-12-03T10:30:00Z", "UTC", -1).is_err());
    }

    #[test]
    fn due_instant_comparison_keeps_submillisecond_precision() {
        let due = DispatchSchedule::from_stored(
            Some("2026-12-03T10:30:00.500001Z"),
            Some("UTC"),
            None,
            None,
        )
        .unwrap();
        assert!(!due.allows_dispatch(at("2026-12-03T10:30:00.500Z")));
        assert!(due.allows_dispatch(at("2026-12-03T10:30:00.501Z")));
    }

    #[test]
    fn quiet_hours_include_start_exclude_end_and_use_the_default_zone_for_immediate_jobs() {
        let immediate =
            DispatchSchedule::from_stored(None, None, Some("23:00"), Some("07:00")).unwrap();
        assert!(immediate.allows_dispatch(at("2026-12-03T15:59:59.999Z")));
        assert!(!immediate.allows_dispatch(at("2026-12-03T16:00:00Z")));
        assert!(!immediate.allows_dispatch(at("2026-12-03T23:59:59.999Z")));
        assert!(immediate.allows_dispatch(at("2026-12-04T00:00:00Z")));
    }

    #[test]
    fn both_dst_folds_obey_the_same_local_interval_and_gaps_do_not_create_wall_times() {
        let policy = |start, end| {
            DispatchSchedule::from_stored(
                Some("2026-01-01T00:00:00Z"),
                Some("America/New_York"),
                Some(start),
                Some(end),
            )
            .unwrap()
        };
        let fold = policy("01:15", "01:45");
        for now in ["2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z"] {
            assert!(!fold.allows_dispatch(at(now)));
        }
        for now in ["2026-11-01T05:45:00Z", "2026-11-01T06:45:00Z"] {
            assert!(fold.allows_dispatch(at(now)));
        }
        let gap = policy("01:30", "03:00");
        assert!(!gap.allows_dispatch(at("2026-03-08T06:59:59Z")));
        assert!(gap.allows_dispatch(at("2026-03-08T07:00:00Z")));
    }

    #[test]
    fn telegram_dispatch_cutoff_includes_quiet_hours_entered_at_dst_transitions() {
        for (start, end, before, boundary) in [
            (
                "02:30",
                "04:00",
                "2026-03-08T06:59:59.999Z",
                "2026-03-08T07:00:00Z",
            ),
            (
                "01:00",
                "01:30",
                "2026-11-01T05:59:59.999Z",
                "2026-11-01T06:00:00Z",
            ),
        ] {
            let schedule = DispatchSchedule::from_stored(
                Some("2026-01-01T00:00:00Z"),
                Some("America/New_York"),
                Some(start),
                Some(end),
            )
            .unwrap();
            assert!(schedule.allows_dispatch(at(before)));
            assert!(!schedule.allows_dispatch(at(boundary)));
            assert_eq!(
                schedule.limit_dispatch_window(at(before), epoch_ms(before) + 10_000),
                epoch_ms(boundary),
            );
        }
    }

    #[test]
    fn malformed_persisted_schedules_and_windows_fail_closed() {
        assert!(DispatchSchedule::from_stored(None, Some("UTC"), None, None).is_none());
        assert!(DispatchSchedule::from_stored(Some("bad"), Some("UTC"), None, None).is_none());
        assert!(
            DispatchSchedule::from_stored(
                Some("2026-12-03T00:00:00Z"),
                Some("Invalid/Zone"),
                None,
                None,
            )
            .is_none()
        );
        for (start, end) in [
            (Some("22:00"), None),
            (Some("22:00"), Some("22:00")),
            (Some("24:00"), Some("06:00")),
            (Some("23:60"), Some("06:00")),
            (Some("2:00"), Some("06:00")),
        ] {
            assert!(DispatchSchedule::from_stored(None, None, start, end).is_none());
        }
    }
}
