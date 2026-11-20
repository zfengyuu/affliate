//! Bounded affiliate-core processing and idempotent deal persistence for inbound messages.

use std::{fmt, time::Duration};

use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Sqlite, Transaction};
use uuid::Uuid;

use crate::{
    db::repositories::ChannelType,
    sidecar::{ProtocolError, SidecarError, SidecarHandle, SidecarRequest},
};

const PROCESS_CONTENT_TIMEOUT: Duration = Duration::from_secs(12);
const PROCESS_CONTENT_MAX_FRAME_BYTES: usize = 256 * 1024;
const FRAME_TIMESTAMP_VARIANCE_BYTES: usize = 64;
const MAX_PROCESSING_LINKS: usize = 64;
const VARIANT_REVIEW_MESSAGE: &str =
    "URL normalization may not preserve the selected SKU; review the variant.";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ProcessingStatus {
    Ready,
    NeedsReview,
    Unsupported,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CandidateStatus {
    Ready,
    NeedsReview,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DiagnosticCode {
    UnsupportedContentType,
    InvalidText,
    MessageTooLong,
    MessageTooLarge,
    NoUrls,
    LinkLimit,
    UnsupportedUrl,
    AffiliateOriginUnsupported,
    ShortLinkResolverUnavailable,
    ShortLinkResolutionFailed,
    ShortLinkLimit,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum WarningCode {
    VariantSelectionNotPreserved,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ProcessingWarning {
    pub code: WarningCode,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ProductCandidate {
    pub canonical_url: String,
    pub shop_id: String,
    pub item_id: String,
    pub model_id: Option<String>,
    pub attribution_status: String,
    pub status: CandidateStatus,
    pub warnings: Vec<ProcessingWarning>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ProcessingDiagnostic {
    pub code: DiagnosticCode,
    pub start: Option<usize>,
    pub end: Option<usize>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct MessageProcessingResult {
    pub status: ProcessingStatus,
    pub product_candidates: Vec<ProductCandidate>,
    pub diagnostics: Vec<ProcessingDiagnostic>,
    pub links_seen: usize,
}

#[derive(Debug)]
pub enum ProcessorError {
    Sidecar,
    InvalidResponse,
    Database(sqlx::Error),
}

impl fmt::Display for ProcessorError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sidecar => formatter.write_str("content processing is temporarily unavailable"),
            Self::InvalidResponse => {
                formatter.write_str("content processor returned an invalid result")
            }
            Self::Database(_) => {
                formatter.write_str("could not persist processed product candidates")
            }
        }
    }
}

impl std::error::Error for ProcessorError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            Self::Sidecar | Self::InvalidResponse => None,
        }
    }
}

impl From<sqlx::Error> for ProcessorError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

impl From<SidecarError> for ProcessorError {
    fn from(_: SidecarError) -> Self {
        Self::Sidecar
    }
}

/// Run the shared TypeScript parser/resolver without holding a database transaction.
pub async fn process_text(
    sidecar: &SidecarHandle,
    account_id: &str,
    channel: ChannelType,
    text: &str,
) -> Result<MessageProcessingResult, ProcessorError> {
    let sidecar = sidecar.clone();
    let account_id = account_id.to_owned();
    let channel = channel.as_db_value().to_owned();
    let payload: Value = json!({ "content": { "kind": "text", "text": text } });
    let preflight = SidecarRequest::new(
        "PROCESS_CONTENT",
        Some(&account_id),
        Some(&channel),
        payload.clone(),
    );
    match preflight.encode(PROCESS_CONTENT_MAX_FRAME_BYTES - FRAME_TIMESTAMP_VARIANCE_BYTES) {
        Ok(_) => {}
        Err(ProtocolError::FrameTooLarge) => return Ok(message_too_large_result()),
        Err(_) => return Err(ProcessorError::Sidecar),
    }

    let response = tokio::task::spawn_blocking(move || {
        sidecar.request(
            "PROCESS_CONTENT",
            Some(&account_id),
            Some(&channel),
            payload,
            Some(PROCESS_CONTENT_TIMEOUT),
        )
    })
    .await
    .map_err(|_| ProcessorError::Sidecar)?;
    let response = match response {
        Ok(response) => response,
        // Also handle a custom lower SidecarConfig limit without making a provider retry loop.
        Err(SidecarError::Protocol(ProtocolError::FrameTooLarge)) => {
            return Ok(message_too_large_result());
        }
        Err(error) => return Err(error.into()),
    };

    if !response.ok {
        return Err(ProcessorError::Sidecar);
    }
    let result = response.result.ok_or(ProcessorError::InvalidResponse)?;
    let result: MessageProcessingResult =
        serde_json::from_value(result).map_err(|_| ProcessorError::InvalidResponse)?;
    validate_result(&result)?;
    Ok(result)
}

pub fn unsupported_content_result() -> MessageProcessingResult {
    MessageProcessingResult {
        status: ProcessingStatus::Unsupported,
        product_candidates: Vec::new(),
        diagnostics: vec![ProcessingDiagnostic {
            code: DiagnosticCode::UnsupportedContentType,
            start: None,
            end: None,
        }],
        links_seen: 0,
    }
}

fn message_too_large_result() -> MessageProcessingResult {
    MessageProcessingResult {
        status: ProcessingStatus::Unsupported,
        product_candidates: Vec::new(),
        diagnostics: vec![ProcessingDiagnostic {
            code: DiagnosticCode::MessageTooLarge,
            start: None,
            end: None,
        }],
        links_seen: 0,
    }
}

/// Persist candidates in the same transaction as their durable inbox row.
/// Existing `(source_message_id, canonical_url, model_id)` candidates are preserved and skipped,
/// so an ACK retry cannot create duplicates and can still fill a previously missing candidate.
pub async fn persist_candidates(
    transaction: &mut Transaction<'_, Sqlite>,
    source_message_id: &str,
    result: &MessageProcessingResult,
) -> Result<u64, ProcessorError> {
    validate_result(result)?;
    let mut inserted = 0;
    for candidate in &result.product_candidates {
        let variant_warning = candidate
            .warnings
            .iter()
            .any(|warning| warning.code == WarningCode::VariantSelectionNotPreserved)
            .then_some(VARIANT_REVIEW_MESSAGE);
        let write = sqlx::query(
            "INSERT INTO deals \
             (id, source_message_id, raw_url, canonical_url, affiliate_url, shop_id, item_id, \
              display_model_id, variant_warning, attribution, status, created_at, updated_at) \
             SELECT ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'UNVERIFIED', 'NEEDS_REVIEW', \
                    strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now') \
             WHERE NOT EXISTS (SELECT 1 FROM deals WHERE source_message_id = ? \
                 AND canonical_url = ? AND display_model_id IS ?)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(source_message_id)
        // Keep untrusted query strings and tracking values out of durable deal rows.
        .bind(&candidate.canonical_url)
        .bind(&candidate.canonical_url)
        .bind(&candidate.shop_id)
        .bind(&candidate.item_id)
        .bind(&candidate.model_id)
        .bind(variant_warning)
        .bind(source_message_id)
        .bind(&candidate.canonical_url)
        .bind(&candidate.model_id)
        .execute(&mut **transaction)
        .await?;
        inserted += write.rows_affected();
    }
    Ok(inserted)
}

fn validate_result(result: &MessageProcessingResult) -> Result<(), ProcessorError> {
    if result.links_seen > 100_000
        || result.product_candidates.len() > MAX_PROCESSING_LINKS
        || result.diagnostics.len() > MAX_PROCESSING_LINKS + 1
    {
        return Err(ProcessorError::InvalidResponse);
    }
    let has_review_candidate = result.product_candidates.iter().any(|candidate| {
        candidate.status == CandidateStatus::NeedsReview || !candidate.warnings.is_empty()
    });
    if has_review_candidate && result.status != ProcessingStatus::NeedsReview {
        return Err(ProcessorError::InvalidResponse);
    }
    if result.status == ProcessingStatus::Unsupported && !result.product_candidates.is_empty() {
        return Err(ProcessorError::InvalidResponse);
    }

    for candidate in &result.product_candidates {
        if !valid_id(&candidate.shop_id)
            || !valid_id(&candidate.item_id)
            || candidate
                .model_id
                .as_deref()
                .is_some_and(|model_id| !valid_id(model_id))
            || candidate.attribution_status != "UNVERIFIED"
            || candidate.canonical_url
                != format!("https://shopee.vn/product-i.{}.{}", candidate.shop_id, candidate.item_id)
            || candidate.warnings.len() > 1
            || candidate.warnings.iter().any(|warning| {
                warning.message != "URL chuẩn hoá không giữ lựa chọn mẫu/SKU; biến thể đã chọn có thể không được bảo toàn."
            })
            || (!candidate.warnings.is_empty() && candidate.status != CandidateStatus::NeedsReview)
        {
            return Err(ProcessorError::InvalidResponse);
        }
    }
    Ok(())
}

fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 20 && value.bytes().all(|byte| byte.is_ascii_digit())
}

/// Read a persisted inbox row id after insert-or-ignore, so retries can reconcile missing deals.
pub async fn source_message_id(
    transaction: &mut Transaction<'_, Sqlite>,
    account_id: &str,
    group_id: &str,
    external_message_id: &str,
) -> Result<String, ProcessorError> {
    sqlx::query_scalar(
        "SELECT id FROM source_messages WHERE account_id = ? AND group_id = ? AND external_message_id = ?",
    )
    .bind(account_id)
    .bind(group_id)
    .bind(external_message_id)
    .fetch_one(&mut **transaction)
    .await
    .map_err(ProcessorError::Database)
}

#[cfg(test)]
mod tests {
    use super::{
        CandidateStatus, DiagnosticCode, FRAME_TIMESTAMP_VARIANCE_BYTES, MessageProcessingResult,
        PROCESS_CONTENT_MAX_FRAME_BYTES, ProcessingDiagnostic, ProcessingStatus, ProcessingWarning,
        ProductCandidate, WarningCode, message_too_large_result, validate_result,
    };
    use crate::sidecar::{ProtocolError, SidecarRequest};
    use serde_json::json;

    fn candidate(status: CandidateStatus, warning: bool) -> ProductCandidate {
        ProductCandidate {
            canonical_url: "https://shopee.vn/product-i.12.34".to_owned(),
            shop_id: "12".to_owned(),
            item_id: "34".to_owned(),
            model_id: warning.then(|| "5".to_owned()),
            attribution_status: "UNVERIFIED".to_owned(),
            status,
            warnings: if warning {
                vec![ProcessingWarning {
                    code: WarningCode::VariantSelectionNotPreserved,
                    message: "URL chuẩn hoá không giữ lựa chọn mẫu/SKU; biến thể đã chọn có thể không được bảo toàn.".to_owned(),
                }]
            } else {
                Vec::new()
            },
        }
    }

    #[test]
    fn accepts_safe_candidate_and_variant_review_status() {
        for product in [
            candidate(CandidateStatus::Ready, false),
            candidate(CandidateStatus::NeedsReview, true),
        ] {
            let result = MessageProcessingResult {
                status: if product.status == CandidateStatus::NeedsReview {
                    ProcessingStatus::NeedsReview
                } else {
                    ProcessingStatus::Ready
                },
                product_candidates: vec![product],
                diagnostics: Vec::new(),
                links_seen: 1,
            };
            assert!(validate_result(&result).is_ok());
        }
    }

    #[test]
    fn rejects_noncanonical_or_secret_bearing_processor_results() {
        let mut product = candidate(CandidateStatus::Ready, false);
        product.canonical_url.push_str("?token=secret");
        let result = MessageProcessingResult {
            status: ProcessingStatus::Ready,
            product_candidates: vec![product],
            diagnostics: Vec::new(),
            links_seen: 1,
        };
        assert!(validate_result(&result).is_err());
    }

    #[test]
    fn unsupported_results_keep_a_stable_diagnostic_code() {
        let result = MessageProcessingResult {
            status: ProcessingStatus::Unsupported,
            product_candidates: Vec::new(),
            diagnostics: vec![ProcessingDiagnostic {
                code: DiagnosticCode::AffiliateOriginUnsupported,
                start: Some(0),
                end: Some(30),
            }],
            links_seen: 1,
        };
        assert!(validate_result(&result).is_ok());
    }

    #[test]
    fn nul_heavy_text_is_classified_before_it_can_overflow_the_ipc_frame() {
        let text = "\0".repeat(44 * 1024);
        let payload = json!({ "content": { "kind": "text", "text": text } });
        let request = SidecarRequest::new(
            "PROCESS_CONTENT",
            Some("mock-account"),
            Some("MOCK"),
            payload,
        );

        assert!(matches!(
            request.encode(PROCESS_CONTENT_MAX_FRAME_BYTES - FRAME_TIMESTAMP_VARIANCE_BYTES),
            Err(ProtocolError::FrameTooLarge)
        ));
        let result = message_too_large_result();
        assert_eq!(result.status, ProcessingStatus::Unsupported);
        assert_eq!(result.diagnostics[0].code, DiagnosticCode::MessageTooLarge);
        assert!(result.product_candidates.is_empty());
    }
}
