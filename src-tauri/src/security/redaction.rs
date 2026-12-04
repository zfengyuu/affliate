use regex::Regex;
use std::sync::OnceLock;

/// Removes credential values and all URL query values before a log record is written.
/// Keep this formatter at the log sink so every Rust record follows the same policy.
pub fn redact_log_message(message: &str) -> String {
    static PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();
    let patterns = PATTERNS.get_or_init(|| {
        [
            r"(?i)((?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer|basic)\s+)[A-Za-z0-9._~+/-]+=*",
            r#"(?i)((?:"?(?:set-cookie|cookies?|zalo[_-]?cookies?)"?\s*:\s*))[^\r\n]*"#,
            r#"(?i)((?:zalo[_-]?cookies?|cookies?|set-cookie)\s*[=:]\s*)(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|[^\r\n,]+)"#,
            r#"(?i)((?:"(?:password|passphrase|token|access[_-]?token|refresh[_-]?token|api[_-]?key|secret(?:[_-]?key)?|session(?:[_-]?(?:id|key))?|qr(?:code)?text|authorization|bot[_-]?token|client[_-]?secret)"|'(?:password|passphrase|token|access[_-]?token|refresh[_-]?token|api[_-]?key|secret(?:[_-]?key)?|session(?:[_-]?(?:id|key))?|qr(?:code)?text|authorization|bot[_-]?token|client[_-]?secret)'|(?:password|passphrase|token|access[_-]?token|refresh[_-]?token|api[_-]?key|secret(?:[_-]?key)?|session(?:[_-]?(?:id|key))?|qr(?:code)?text|authorization|bot[_-]?token|client[_-]?secret))\s*[:=]\s*)(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|[^\s,;&]+)"#,
            r"(?i)(https?://api\.telegram\.org/(?:file/)?bot)[^/\s?#]+",
            r"([?&][^=&#\s]+=)[^&#\s]*",
            r"(?i)(https?://)[^/@:\s]+:[^/@\s]+@",
        ]
        .into_iter()
        .map(|pattern| Regex::new(pattern).expect("static redaction regex is valid"))
        .collect()
    });

    let mut redacted = message.to_owned();
    for pattern in patterns {
        redacted = pattern.replace_all(&redacted, "$1[REDACTED]").into_owned();
    }
    redacted
}

#[cfg(test)]
#[test]
fn telegram_api_urls_redact_secrets_from_the_path() {
    let fixture = "42:fixture-value";
    let error = format!(
        "https://api.telegram.org/bot{fixture}/getMe https://api.telegram.org/file/bot{fixture}/photo"
    );
    let redacted = redact_log_message(&error);
    assert!(!redacted.contains(fixture));
    assert!(redacted.contains("/getMe"));
    assert!(redacted.contains("/photo"));
}
