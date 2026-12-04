-- Deal jobs retain their original provenance. Manual broadcasts identify the
-- confirmed batch and permission instead, without synthesizing a deal or route.
CREATE TABLE jobs_v8 (
    id TEXT PRIMARY KEY NOT NULL,
    deal_id TEXT,
    route_id TEXT,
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
    scheduled_at TEXT,
    schedule_timezone TEXT,
    broadcast_id TEXT,
    broadcast_permission_id TEXT,
    CHECK (
        (status = 'SENDING' AND lease_until IS NOT NULL AND lease_until_ms IS NOT NULL AND lease_token IS NOT NULL)
        OR (status <> 'SENDING' AND lease_until IS NULL AND lease_until_ms IS NULL AND lease_token IS NULL)
    ),
    CHECK ((scheduled_at IS NULL) = (schedule_timezone IS NULL)),
    CHECK (
        (broadcast_id IS NULL AND broadcast_permission_id IS NULL AND deal_id IS NOT NULL AND route_id IS NOT NULL)
        OR (broadcast_id IS NOT NULL AND broadcast_permission_id IS NOT NULL AND deal_id IS NULL AND route_id IS NULL
            AND scheduled_at IS NOT NULL)
    ),
    FOREIGN KEY (deal_id) REFERENCES deals(id) ON DELETE CASCADE,
    FOREIGN KEY (route_id) REFERENCES routes(id) ON DELETE RESTRICT
);

INSERT INTO jobs_v8 (
    id, deal_id, route_id, destination_channel, destination_account_id, destination_group_id,
    status, payload_text, lease_until, lease_until_ms, lease_token, attempts, last_error, sent_at,
    external_sent_message_id, created_at, updated_at, scheduled_at, schedule_timezone
)
SELECT
    id, deal_id, route_id, destination_channel, destination_account_id, destination_group_id,
    status, payload_text, lease_until, lease_until_ms, lease_token, attempts, last_error, sent_at,
    external_sent_message_id, created_at, updated_at, scheduled_at, schedule_timezone
FROM jobs;

DROP TABLE jobs;
ALTER TABLE jobs_v8 RENAME TO jobs;

CREATE INDEX idx_jobs_status_lease ON jobs(status, lease_until_ms);
CREATE INDEX idx_jobs_queue_claim ON jobs(status, created_at, id) WHERE status = 'QUEUED';
CREATE INDEX idx_jobs_schedule_due ON jobs(status, scheduled_at, created_at, id) WHERE status = 'QUEUED';
CREATE UNIQUE INDEX idx_jobs_broadcast_destination
    ON jobs(broadcast_id, destination_channel, destination_group_id) WHERE broadcast_id IS NOT NULL;
