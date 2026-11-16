-- Initial local schema. SQLx records this migration as version 1 in
-- _sqlx_migrations. Credentials are stored by reference only; never add secrets here.

CREATE TABLE accounts (
    id TEXT PRIMARY KEY NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('MOCK', 'ZALO_PERSONAL', 'ZALO_GMF', 'TELEGRAM')),
    external_account_id TEXT,
    display_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'DISCONNECTED'
        CHECK (status IN ('DISCONNECTED', 'CONNECTING', 'ONLINE', 'DEGRADED', 'QR_REQUIRED', 'ERROR')),
    is_test_account INTEGER NOT NULL DEFAULT 0 CHECK (is_test_account IN (0, 1)),
    secret_ref TEXT,
    last_heartbeat TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (channel, external_account_id)
);

CREATE TABLE affiliate_profiles (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    marketplace TEXT NOT NULL DEFAULT 'SHOPEE',
    affiliate_id TEXT NOT NULL,
    default_sub_id TEXT NOT NULL,
    converter_mode TEXT NOT NULL DEFAULT 'DRAFT_AN_REDIR',
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    created_at TEXT NOT NULL,
    UNIQUE (marketplace, affiliate_id)
);

CREATE TABLE app_settings (
    key TEXT PRIMARY KEY NOT NULL,
    json_value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE group_permissions (
    id TEXT PRIMARY KEY NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('MOCK', 'ZALO_PERSONAL', 'ZALO_GMF', 'TELEGRAM')),
    account_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    group_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'UNAUTHORIZED'
        CHECK (role IN ('UNAUTHORIZED', 'SOURCE', 'DESTINATION', 'BIDIRECTIONAL')),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    authorized_at TEXT,
    notes TEXT,
    UNIQUE (channel, account_id, group_id),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE source_messages (
    id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL,
    group_id TEXT NOT NULL,
    external_message_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    sender_name TEXT,
    sender_is_self INTEGER NOT NULL DEFAULT 0 CHECK (sender_is_self IN (0, 1)),
    raw_text_excerpt TEXT NOT NULL CHECK (length(raw_text_excerpt) <= 1000),
    content_hash TEXT NOT NULL,
    received_at TEXT NOT NULL,
    UNIQUE (account_id, group_id, external_message_id),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT
);

CREATE TABLE routes (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    source_channel TEXT NOT NULL CHECK (source_channel IN ('MOCK', 'ZALO_PERSONAL', 'ZALO_GMF', 'TELEGRAM')),
    source_group_id TEXT NOT NULL,
    destination_channel TEXT NOT NULL CHECK (destination_channel IN ('MOCK', 'ZALO_PERSONAL', 'ZALO_GMF', 'TELEGRAM')),
    destination_group_id TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'CROSS_GROUP_REPUBLISH'
        CHECK (mode IN ('CROSS_GROUP_REPUBLISH', 'IN_GROUP_REPLY')),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    requires_approval INTEGER NOT NULL DEFAULT 1 CHECK (requires_approval IN (0, 1)),
    send_pacing_seconds INTEGER NOT NULL DEFAULT 5 CHECK (send_pacing_seconds > 0),
    max_posts_per_hour INTEGER NOT NULL DEFAULT 20 CHECK (max_posts_per_hour > 0),
    quiet_hours_start TEXT,
    quiet_hours_end TEXT,
    keyword_filters TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE deals (
    id TEXT PRIMARY KEY NOT NULL,
    source_message_id TEXT,
    raw_url TEXT NOT NULL,
    canonical_url TEXT NOT NULL,
    affiliate_url TEXT,
    shop_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    display_model_id TEXT,
    title TEXT,
    price_amount REAL CHECK (price_amount IS NULL OR price_amount >= 0),
    price_currency TEXT DEFAULT 'VND',
    original_caption TEXT,
    edited_caption TEXT,
    variant_warning TEXT,
    attribution TEXT NOT NULL DEFAULT 'UNVERIFIED'
        CHECK (attribution IN ('UNVERIFIED', 'REDIRECT_TESTED', 'DASHBOARD_CLICK_VERIFIED', 'ORDER_VERIFIED', 'COMMISSION_APPROVED')),
    status TEXT NOT NULL DEFAULT 'NEEDS_REVIEW'
        CHECK (status IN ('DETECTED', 'PARSED', 'NEEDS_REVIEW', 'APPROVED', 'QUEUED', 'SENDING', 'SENT', 'RETRYABLE_FAILED', 'FATAL_FAILED', 'UNKNOWN_RESULT', 'SKIPPED', 'CANCELLED')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (source_message_id) REFERENCES source_messages(id) ON DELETE SET NULL
);

CREATE TABLE jobs (
    id TEXT PRIMARY KEY NOT NULL,
    deal_id TEXT NOT NULL,
    route_id TEXT NOT NULL,
    destination_channel TEXT NOT NULL CHECK (destination_channel IN ('MOCK', 'ZALO_PERSONAL', 'ZALO_GMF', 'TELEGRAM')),
    destination_account_id TEXT NOT NULL,
    destination_group_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'QUEUED'
        CHECK (status IN ('DETECTED', 'PARSED', 'NEEDS_REVIEW', 'APPROVED', 'QUEUED', 'SENDING', 'SENT', 'RETRYABLE_FAILED', 'FATAL_FAILED', 'UNKNOWN_RESULT', 'SKIPPED', 'CANCELLED')),
    payload_text TEXT NOT NULL,
    lease_until TEXT,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error TEXT,
    sent_at TEXT,
    external_sent_message_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE CASCADE,
    FOREIGN KEY (route_id) REFERENCES routes(id) ON DELETE RESTRICT
);

CREATE TABLE activity_events (
    id TEXT PRIMARY KEY NOT NULL,
    severity TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('DEBUG', 'INFO', 'WARN', 'ERROR')),
    component TEXT NOT NULL,
    event_type TEXT NOT NULL,
    message TEXT NOT NULL,
    details TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX idx_accounts_status ON accounts(status);
CREATE INDEX idx_group_permissions_account ON group_permissions(account_id);
CREATE INDEX idx_source_messages_received_at ON source_messages(received_at);
CREATE INDEX idx_deals_shop_item_model ON deals(shop_id, item_id, display_model_id);
CREATE INDEX idx_jobs_status_lease ON jobs(status, lease_until);
CREATE INDEX idx_activity_created ON activity_events(created_at);
