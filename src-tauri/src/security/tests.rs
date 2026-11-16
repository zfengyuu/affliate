use super::redact_log_message;

#[test]
fn redacts_cookie_and_cookie_header_values() {
    let header = redact_log_message("Cookie: session=cookie-sentinel; csrf=csrf-sentinel");
    let field = redact_log_message("zalo_cookie=cookie-sentinel");
    let json = redact_log_message(r#"{"cookies":["cookie-sentinel"],"ok":true}"#);

    assert!(!header.contains("cookie-sentinel"));
    assert!(!header.contains("csrf-sentinel"));
    assert!(header.contains("[REDACTED]"));
    assert!(!field.contains("cookie-sentinel"));
    assert!(!json.contains("cookie-sentinel"));
}

#[test]
fn redacts_token_and_authorization_values() {
    let message = redact_log_message(
        "token=token-sentinel access_token=access-sentinel Authorization: Bearer bearer-sentinel authorization=Bearer assigned-bearer-sentinel",
    );

    for secret in [
        "token-sentinel",
        "access-sentinel",
        "bearer-sentinel",
        "assigned-bearer-sentinel",
    ] {
        assert!(!message.contains(secret), "unredacted marker: {secret}");
    }
    assert!(message.contains("token=[REDACTED]"));
}

#[test]
fn redacts_every_url_query_value_and_json_secret_field() {
    let message = redact_log_message(
        r#"GET https://example.test/path?item_id=item-sentinel&sub_id=sub-sentinel "password":"password-sentinel""#,
    );

    for secret in ["item-sentinel", "sub-sentinel", "password-sentinel"] {
        assert!(!message.contains(secret), "unredacted marker: {secret}");
    }
    assert!(message.contains("item_id=[REDACTED]"));
    assert!(message.contains("sub_id=[REDACTED]"));
}

#[test]
fn leaves_non_sensitive_diagnostic_text_readable() {
    assert_eq!(
        redact_log_message("repository operation failed: account not found"),
        "repository operation failed: account not found"
    );
}
