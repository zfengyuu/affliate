-- P05-T06: make jobs a durable, lease-protected per-destination publish queue.
-- A process restart while sending is ambiguous, so legacy SENDING rows become UNKNOWN.
CREATE TABLE jobs_v5 (
    id TEXT PRIMARY KEY NOT NULL,
    deal_id TEXT NOT NULL,
    route_id TEXT NOT NULL,
    destination_channel TEXT NOT NULL CHECK (destination_channel IN ('MOCK', 'ZALO_PERSONAL', 'ZALO_GMF', 'TELEGRAM')),
    destination_account_id TEXT NOT NULL,
    destination_group_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING_REVIEW'
        CHECK (status IN ('PENDING_REVIEW', 'APPROVED', 'QUEUED', 'SENDING', 'SENT', 'FAILED', 'UNKNOWN', 'SKIPPED', 'CANCELLED')),
    payload_text TEXT NOT NULL,
    lease_until TEXT,
    lease_until_ms INTEGER,
    lease_token TEXT,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error TEXT,
    sent_at TEXT,
    external_sent_message_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (
        (status = 'SENDING' AND lease_until IS NOT NULL AND lease_until_ms IS NOT NULL AND lease_token IS NOT NULL)
        OR (status <> 'SENDING' AND lease_until IS NULL AND lease_until_ms IS NULL AND lease_token IS NULL)
    ),
    FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE CASCADE,
    FOREIGN KEY (route_id) REFERENCES routes(id) ON DELETE RESTRICT
);

INSERT INTO jobs_v5 (
    id, deal_id, route_id, destination_channel, destination_account_id, destination_group_id,
    status, payload_text, lease_until, lease_until_ms, lease_token, attempts, last_error,
    sent_at, external_sent_message_id, created_at, updated_at
)
SELECT
    id, deal_id, route_id, destination_channel, destination_account_id, destination_group_id,
    CASE status
        WHEN 'DETECTED' THEN 'PENDING_REVIEW'
        WHEN 'PARSED' THEN 'PENDING_REVIEW'
        WHEN 'NEEDS_REVIEW' THEN 'PENDING_REVIEW'
        WHEN 'RETRYABLE_FAILED' THEN 'FAILED'
        WHEN 'FATAL_FAILED' THEN 'FAILED'
        WHEN 'UNKNOWN_RESULT' THEN 'UNKNOWN'
        WHEN 'SENDING' THEN 'UNKNOWN'
        ELSE status
    END,
    payload_text, NULL, NULL, NULL, attempts,
    CASE WHEN status = 'SENDING' THEN COALESCE(last_error, 'Legacy SENDING outcome requires manual reconciliation') ELSE last_error END,
    sent_at, external_sent_message_id, created_at, updated_at
FROM jobs;

DROP TABLE jobs;
ALTER TABLE jobs_v5 RENAME TO jobs;

CREATE INDEX idx_jobs_status_lease ON jobs(status, lease_until_ms);
CREATE INDEX idx_jobs_queue_claim ON jobs(status, created_at, id) WHERE status = 'QUEUED';
