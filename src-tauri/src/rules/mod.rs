//! Deterministic, fail-closed route evaluation shared by route commands and future workers.

use std::str::FromStr;

use serde::Serialize;
use sqlx::{Row, SqlitePool, sqlite::SqliteRow};
use time::OffsetDateTime;

use crate::{db::repositories::ChannelType, pipeline::permissions::check_source_permission};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RouteMode {
    Reply,
    Republish,
}

impl RouteMode {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "IN_GROUP_REPLY" => Some(Self::Reply),
            "CROSS_GROUP_REPUBLISH" => Some(Self::Republish),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouteEndpoint {
    pub channel: ChannelType,
    pub group_id: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouteRule {
    pub id: String,
    pub source: RouteEndpoint,
    pub destination: RouteEndpoint,
    pub mode: RouteMode,
    pub enabled: bool,
    pub requires_approval: bool,
    pub max_posts_per_hour: u32,
    pub quiet_hours_start: Option<String>,
    pub quiet_hours_end: Option<String>,
    /// Every configured keyword must occur in the sample, case-insensitively.
    pub keyword_filters: Vec<String>,
}

impl RouteRule {
    pub fn from_row(row: &SqliteRow) -> Result<Self, ()> {
        let id: String = row.try_get("id").map_err(|_| ())?;
        let source_channel: String = row.try_get("source_channel").map_err(|_| ())?;
        let source_group_id: String = row.try_get("source_group_id").map_err(|_| ())?;
        let destination_channel: String = row.try_get("destination_channel").map_err(|_| ())?;
        let destination_group_id: String = row.try_get("destination_group_id").map_err(|_| ())?;
        let mode: String = row.try_get("mode").map_err(|_| ())?;
        let enabled: i64 = row.try_get("enabled").map_err(|_| ())?;
        let requires_approval: i64 = row.try_get("requires_approval").map_err(|_| ())?;
        let max_posts_per_hour: i64 = row.try_get("max_posts_per_hour").map_err(|_| ())?;
        let quiet_hours_start: Option<String> = row.try_get("quiet_hours_start").map_err(|_| ())?;
        let quiet_hours_end: Option<String> = row.try_get("quiet_hours_end").map_err(|_| ())?;
        let filters: Option<String> = row.try_get("keyword_filters").map_err(|_| ())?;
        let keyword_filters = match filters {
            Some(serialized) => serde_json::from_str::<Vec<String>>(&serialized).map_err(|_| ())?,
            None => Vec::new(),
        };

        Ok(Self {
            id,
            source: RouteEndpoint {
                channel: ChannelType::from_str(&source_channel).map_err(|_| ())?,
                group_id: source_group_id,
            },
            destination: RouteEndpoint {
                channel: ChannelType::from_str(&destination_channel).map_err(|_| ())?,
                group_id: destination_group_id,
            },
            mode: RouteMode::parse(&mode).ok_or(())?,
            enabled: enabled == 1,
            requires_approval: requires_approval != 0,
            max_posts_per_hour: u32::try_from(max_posts_per_hour).map_err(|_| ())?,
            quiet_hours_start,
            quiet_hours_end,
            keyword_filters,
        })
    }

    /// More required keywords make a rule more specific. Ties are resolved by route ID.
    pub fn priority_score(&self) -> usize {
        self.keyword_filters.len()
    }
}

#[derive(Clone, Copy, Debug)]
pub struct RouteEvaluationContext<'a> {
    pub source_channel: ChannelType,
    pub source_group_id: &'a str,
    pub sample_text: &'a str,
    /// Stable reason code from the shared source permission guard, or None when allowed.
    pub source_permission_reason: Option<&'a str>,
    pub posts_in_last_hour: u32,
    /// Caller supplies local wall-clock minutes; tests inject a fixed value.
    pub local_minute_of_day: Option<u16>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct DryRunResult {
    pub matched: bool,
    pub reason: String,
    pub parsed_urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant_warning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_caption_preview: Option<String>,
    pub would_queue: bool,
}

impl DryRunResult {
    fn denied(code: &str, message: &str) -> Self {
        Self {
            matched: false,
            reason: format!("[{code}] {message}"),
            parsed_urls: Vec::new(),
            variant_warning: None,
            output_caption_preview: None,
            would_queue: false,
        }
    }

    fn matched(code: &str, message: &str, sample_text: &str, would_queue: bool) -> Self {
        Self {
            matched: true,
            reason: format!("[{code}] {message}"),
            parsed_urls: Vec::new(),
            variant_warning: None,
            output_caption_preview: Some(sample_text.to_owned()),
            would_queue,
        }
    }
}

#[derive(Debug)]
pub enum RouteEngineError {
    NotFound,
    Database(sqlx::Error),
}

impl From<sqlx::Error> for RouteEngineError {
    fn from(value: sqlx::Error) -> Self {
        Self::Database(value)
    }
}

/// Validate exact route endpoints and mode semantics before persistence.
pub fn validate_route_endpoints(
    source_channel: &str,
    source_group_id: &str,
    destination_channel: &str,
    destination_group_id: &str,
    mode: &str,
) -> Result<(), &'static str> {
    if !is_explicit_group(source_group_id) || !is_explicit_group(destination_group_id) {
        return Err("ROUTE_GROUP_REQUIRED");
    }

    let same_endpoint =
        source_channel == destination_channel && source_group_id == destination_group_id;
    match RouteMode::parse(mode).ok_or("ROUTE_MODE_INVALID")? {
        RouteMode::Republish if same_endpoint => Err("REPUBLISH_SAME_ENDPOINT"),
        RouteMode::Reply if !same_endpoint => Err("REPLY_ENDPOINT_MISMATCH"),
        _ => Ok(()),
    }
}

pub fn order_rules_by_priority(rules: &mut [RouteRule]) {
    rules.sort_by(|left, right| {
        right
            .priority_score()
            .cmp(&left.priority_score())
            .then_with(|| left.id.cmp(&right.id))
    });
}

pub fn evaluate_rule(rule: &RouteRule, context: RouteEvaluationContext<'_>) -> DryRunResult {
    if validate_route_endpoints(
        rule.source.channel.as_db_value(),
        &rule.source.group_id,
        rule.destination.channel.as_db_value(),
        &rule.destination.group_id,
        match rule.mode {
            RouteMode::Reply => "IN_GROUP_REPLY",
            RouteMode::Republish => "CROSS_GROUP_REPUBLISH",
        },
    )
    .is_err()
    {
        return DryRunResult::denied(
            "INVALID_ROUTE_CONFIG",
            "Tuyến lưu trữ có cấu hình nguồn hoặc đích không hợp lệ.",
        );
    }
    if !rule.enabled {
        return DryRunResult::denied("ROUTE_DISABLED", "Tuyến đang tắt.");
    }
    if context.source_channel != rule.source.channel
        || context.source_group_id != rule.source.group_id
    {
        return DryRunResult::denied(
            "SOURCE_MISMATCH",
            "Tin mẫu không thuộc đúng kênh và nhóm nguồn của tuyến.",
        );
    }
    if let Some(reason) = context.source_permission_reason {
        return DryRunResult::denied(
            reason,
            "Nhóm nguồn không có quyền nhận tin hợp lệ; hãy kiểm tra quyền và thời hạn đồng ý.",
        );
    }
    if rule.keyword_filters.iter().any(|filter| {
        filter.trim().is_empty() || filter.trim() != filter || filter.chars().count() > 200
    }) {
        return DryRunResult::denied("INVALID_ROUTE_FILTER", "Bộ lọc của tuyến không hợp lệ.");
    }
    let normalized_text = context.sample_text.to_lowercase();
    if !rule
        .keyword_filters
        .iter()
        .all(|filter| normalized_text.contains(&filter.to_lowercase()))
    {
        return DryRunResult::denied(
            "KEYWORD_FILTER_MISMATCH",
            "Tin mẫu không khớp tất cả từ khóa bắt buộc của tuyến.",
        );
    }
    if rule.max_posts_per_hour == 0 {
        return DryRunResult::denied(
            "INVALID_ROUTE_CAP",
            "Giới hạn gửi mỗi giờ của tuyến phải lớn hơn không.",
        );
    }
    if let Some((start, end)) = quiet_hours(&rule.quiet_hours_start, &rule.quiet_hours_end) {
        let Some(local_minute) = context.local_minute_of_day else {
            return DryRunResult::matched(
                "LOCAL_TIME_UNAVAILABLE",
                "Không xác định được giờ địa phương; lịch được chặn an toàn.",
                context.sample_text,
                false,
            );
        };
        if local_minute >= 24 * 60 {
            return DryRunResult::matched(
                "LOCAL_TIME_INVALID",
                "Giờ địa phương không hợp lệ; lịch được chặn an toàn.",
                context.sample_text,
                false,
            );
        }
        if is_within_quiet_hours(local_minute, start, end) {
            return DryRunResult::matched(
                "QUIET_HOURS",
                "Hiện đang trong giờ yên lặng của tuyến.",
                context.sample_text,
                false,
            );
        }
    } else if rule.quiet_hours_start.is_some() || rule.quiet_hours_end.is_some() {
        return DryRunResult::denied(
            "INVALID_ROUTE_SCHEDULE",
            "Lịch yên lặng cần hai giờ hợp lệ, khác nhau.",
        );
    }
    if context.posts_in_last_hour >= rule.max_posts_per_hour {
        return DryRunResult::matched(
            "RATE_LIMIT_REACHED",
            "Tuyến đã đạt giới hạn bài trong một giờ gần đây.",
            context.sample_text,
            false,
        );
    }
    if rule.requires_approval {
        return DryRunResult::matched(
            "APPROVAL_REQUIRED",
            "Tuyến khớp; cần duyệt trước khi đưa vào hàng gửi.",
            context.sample_text,
            false,
        );
    }
    DryRunResult::matched(
        "WOULD_QUEUE",
        "Tuyến khớp và đủ điều kiện đưa vào hàng gửi trong mô phỏng.",
        context.sample_text,
        true,
    )
}

/// Evaluate one stored route without sending or persisting anything.
pub async fn dry_run_route(
    pool: &SqlitePool,
    route_id: &str,
    sample_text: &str,
    local_minute_of_day: Option<u16>,
) -> Result<DryRunResult, RouteEngineError> {
    let row = sqlx::query("SELECT * FROM routes WHERE id = ?")
        .bind(route_id)
        .fetch_optional(pool)
        .await?
        .ok_or(RouteEngineError::NotFound)?;
    let Ok(rule) = RouteRule::from_row(&row) else {
        return Ok(DryRunResult::denied(
            "INVALID_ROUTE_CONFIG",
            "Tuyến lưu trữ không hợp lệ và không thể chạy thử.",
        ));
    };

    let source_account = resolve_source_account(pool, &rule.source).await?;
    let permission_reason = match source_account {
        SourceAccountMapping::Missing => Some("SOURCE_ACCOUNT_UNRESOLVED"),
        SourceAccountMapping::Ambiguous => Some("SOURCE_ACCOUNT_AMBIGUOUS"),
        SourceAccountMapping::Unique(account_id) => {
            let decision = check_source_permission(
                pool,
                &account_id,
                rule.source.channel,
                &rule.source.group_id,
            )
            .await?;
            if decision.allowed {
                None
            } else {
                Some(
                    decision
                        .reason
                        .map(|reason| reason.code())
                        .unwrap_or("SOURCE_PERMISSION_DENIED"),
                )
            }
        }
    };

    let posts_in_last_hour = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM jobs WHERE route_id = ? \
         AND status IN ('APPROVED','QUEUED','SENDING','SENT','UNKNOWN_RESULT') \
         AND julianday(COALESCE(sent_at, created_at)) >= julianday('now', '-1 hour')",
    )
    .bind(route_id)
    .fetch_one(pool)
    .await?;

    Ok(evaluate_rule(
        &rule,
        RouteEvaluationContext {
            source_channel: rule.source.channel,
            source_group_id: &rule.source.group_id,
            sample_text,
            source_permission_reason: permission_reason,
            posts_in_last_hour: u32::try_from(posts_in_last_hour).unwrap_or(u32::MAX),
            local_minute_of_day,
        },
    ))
}

enum SourceAccountMapping {
    Missing,
    Ambiguous,
    Unique(String),
}

async fn resolve_source_account(
    pool: &SqlitePool,
    source: &RouteEndpoint,
) -> Result<SourceAccountMapping, sqlx::Error> {
    let account_ids = sqlx::query_scalar::<_, String>(
        "SELECT DISTINCT a.id FROM accounts AS a \
         INNER JOIN group_permissions AS gp ON gp.account_id = a.id \
         WHERE a.channel = ? AND gp.channel = ? AND gp.group_id = ? \
         ORDER BY a.id LIMIT 2",
    )
    .bind(source.channel.as_db_value())
    .bind(source.channel.as_db_value())
    .bind(&source.group_id)
    .fetch_all(pool)
    .await?;
    Ok(match account_ids.as_slice() {
        [] => SourceAccountMapping::Missing,
        [account_id] => SourceAccountMapping::Unique(account_id.clone()),
        _ => SourceAccountMapping::Ambiguous,
    })
}

pub fn current_local_minute_of_day() -> Option<u16> {
    let local = OffsetDateTime::now_local().ok()?;
    Some(u16::from(local.hour()) * 60 + u16::from(local.minute()))
}

fn is_explicit_group(group_id: &str) -> bool {
    !group_id.is_empty()
        && group_id.trim() == group_id
        && group_id.len() <= 128
        && group_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-.:".contains(&byte))
}

fn quiet_hours(start: &Option<String>, end: &Option<String>) -> Option<(u16, u16)> {
    let (Some(start), Some(end)) = (start.as_deref(), end.as_deref()) else {
        return None;
    };
    let start = parse_hhmm(start)?;
    let end = parse_hhmm(end)?;
    (start != end).then_some((start, end))
}

fn parse_hhmm(value: &str) -> Option<u16> {
    let bytes = value.as_bytes();
    if bytes.len() != 5
        || bytes[2] != b':'
        || !bytes[0..2].iter().all(u8::is_ascii_digit)
        || !bytes[3..5].iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    let hour = u16::from(bytes[0] - b'0') * 10 + u16::from(bytes[1] - b'0');
    let minute = u16::from(bytes[3] - b'0') * 10 + u16::from(bytes[4] - b'0');
    (hour < 24 && minute < 60).then_some(hour * 60 + minute)
}

fn is_within_quiet_hours(now: u16, start: u16, end: u16) -> bool {
    if start < end {
        (start..end).contains(&now)
    } else {
        now >= start || now < end
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(id: &str, mode: RouteMode, source: &str, destination: &str) -> RouteRule {
        RouteRule {
            id: id.to_owned(),
            source: RouteEndpoint {
                channel: ChannelType::Mock,
                group_id: source.to_owned(),
            },
            destination: RouteEndpoint {
                channel: ChannelType::Mock,
                group_id: destination.to_owned(),
            },
            mode,
            enabled: true,
            requires_approval: false,
            max_posts_per_hour: 20,
            quiet_hours_start: None,
            quiet_hours_end: None,
            keyword_filters: Vec::new(),
        }
    }

    fn context<'a>(sample_text: &'a str, source_group_id: &'a str) -> RouteEvaluationContext<'a> {
        RouteEvaluationContext {
            source_channel: ChannelType::Mock,
            source_group_id,
            sample_text,
            source_permission_reason: None,
            posts_in_last_hour: 0,
            local_minute_of_day: Some(12 * 60),
        }
    }

    #[test]
    fn route_matrix_requires_explicit_groups_and_valid_mode_endpoints() {
        let cases = [
            (
                "republish_same_denied",
                "g1",
                "g1",
                "CROSS_GROUP_REPUBLISH",
                false,
            ),
            (
                "republish_distinct_allowed",
                "g1",
                "g2",
                "CROSS_GROUP_REPUBLISH",
                true,
            ),
            ("reply_same_allowed", "g1", "g1", "IN_GROUP_REPLY", true),
            ("reply_distinct_denied", "g1", "g2", "IN_GROUP_REPLY", false),
            ("wildcard_denied", "*", "g2", "CROSS_GROUP_REPUBLISH", false),
            (
                "wildcard_pattern_denied",
                "g*",
                "g2",
                "CROSS_GROUP_REPUBLISH",
                false,
            ),
        ];
        for (name, source, destination, mode, expected) in cases {
            let actual = validate_route_endpoints("MOCK", source, "MOCK", destination, mode);
            assert_eq!(actual.is_ok(), expected, "case {name}");
        }
    }

    #[test]
    fn exact_source_matching_permission_filters_caps_and_approval_are_fail_closed() {
        let mut candidate = rule("route-a", RouteMode::Republish, "source", "destination");
        candidate.keyword_filters = vec!["shopee".into(), "áo".into()];
        let decision = evaluate_rule(&candidate, context("Mẫu SHOPEE áo", "source"));
        assert!(decision.would_queue);
        assert!(decision.matched);

        let wrong_source = evaluate_rule(&candidate, context("Mẫu SHOPEE áo", "another"));
        assert!(!wrong_source.would_queue);
        assert!(wrong_source.reason.contains("SOURCE_MISMATCH"));

        let filter_miss = evaluate_rule(&candidate, context("Mẫu SHOPEE", "source"));
        assert!(!filter_miss.would_queue);
        assert!(filter_miss.reason.contains("KEYWORD_FILTER_MISMATCH"));

        let mut permission_context = context("Mẫu SHOPEE áo", "source");
        permission_context.source_permission_reason = Some("SOURCE_CONSENT_EXPIRED");
        let denied = evaluate_rule(&candidate, permission_context);
        assert!(!denied.would_queue);
        assert!(denied.reason.contains("SOURCE_CONSENT_EXPIRED"));

        let mut capped_context = context("Mẫu SHOPEE áo", "source");
        capped_context.posts_in_last_hour = 20;
        let capped = evaluate_rule(&candidate, capped_context);
        assert!(capped.matched);
        assert!(!capped.would_queue);
        assert!(capped.reason.contains("RATE_LIMIT_REACHED"));

        candidate.requires_approval = true;
        let review = evaluate_rule(&candidate, context("Mẫu SHOPEE áo", "source"));
        assert!(review.matched);
        assert!(!review.would_queue);
        assert!(review.reason.contains("APPROVAL_REQUIRED"));
    }

    #[test]
    fn quiet_hours_handle_overnight_and_unknown_local_offset_fails_closed() {
        let mut candidate = rule("night", RouteMode::Republish, "source", "destination");
        candidate.quiet_hours_start = Some("23:00".into());
        candidate.quiet_hours_end = Some("07:00".into());

        let mut at_night = context("sample", "source");
        at_night.local_minute_of_day = Some(23 * 60);
        let denied = evaluate_rule(&candidate, at_night);
        assert!(denied.matched);
        assert!(!denied.would_queue);
        assert!(denied.reason.contains("QUIET_HOURS"));

        let mut unavailable = context("sample", "source");
        unavailable.local_minute_of_day = None;
        let denied = evaluate_rule(&candidate, unavailable);
        assert!(denied.matched);
        assert!(!denied.would_queue);
        assert!(denied.reason.contains("LOCAL_TIME_UNAVAILABLE"));

        let mut daytime = context("sample", "source");
        daytime.local_minute_of_day = Some(12 * 60);
        assert!(evaluate_rule(&candidate, daytime).would_queue);
        let mut quiet_end = context("sample", "source");
        quiet_end.local_minute_of_day = Some(7 * 60);
        assert!(evaluate_rule(&candidate, quiet_end).would_queue);
    }

    #[test]
    fn rule_priority_is_specificity_then_stable_route_id() {
        let mut broad = rule("z-broad", RouteMode::Republish, "source", "dest-a");
        let mut specific_b = rule("b-specific", RouteMode::Republish, "source", "dest-b");
        let mut specific_a = rule("a-specific", RouteMode::Republish, "source", "dest-c");
        broad.keyword_filters = vec!["one".into()];
        specific_a.keyword_filters = vec!["one".into(), "two".into()];
        specific_b.keyword_filters = vec!["x".into(), "y".into()];
        let mut rules = vec![broad, specific_b, specific_a];
        order_rules_by_priority(&mut rules);
        assert_eq!(
            rules
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            vec!["a-specific", "b-specific", "z-broad"]
        );
    }

    #[test]
    fn dry_run_result_serialization_is_repeatable_and_never_sends() {
        let candidate = rule("route-a", RouteMode::Republish, "source", "destination");
        let first = evaluate_rule(&candidate, context("fixture only", "source"));
        let second = evaluate_rule(&candidate, context("fixture only", "source"));
        assert!(first.would_queue);
        assert_eq!(
            serde_json::to_string(&first).expect("serialize dry run"),
            serde_json::to_string(&second).expect("serialize repeated dry run")
        );
        assert_eq!(
            first.output_caption_preview.as_deref(),
            Some("fixture only")
        );
        assert!(first.parsed_urls.is_empty());
    }
}
