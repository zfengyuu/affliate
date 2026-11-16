-- P02-T05: correlate minimal audit events and persist explicit local health observations.
-- Existing event rows remain readable; new columns are nullable for migration compatibility.
ALTER TABLE activity_events ADD COLUMN cause TEXT;
ALTER TABLE activity_events ADD COLUMN phase TEXT;
ALTER TABLE activity_events ADD COLUMN correlation_id TEXT;
ALTER TABLE activity_events ADD COLUMN trace_id TEXT;
ALTER TABLE activity_events ADD COLUMN route_id TEXT;
ALTER TABLE activity_events ADD COLUMN job_id TEXT;

CREATE INDEX idx_activity_route_created ON activity_events(route_id, created_at);
CREATE INDEX idx_activity_job_created ON activity_events(job_id, created_at);
CREATE INDEX idx_activity_correlation ON activity_events(correlation_id);

-- Timeline events may be removed by an explicit privacy/retention purge, but their contents
-- cannot be rewritten in place.
CREATE TRIGGER activity_events_no_update
BEFORE UPDATE ON activity_events
BEGIN
    SELECT RAISE(ABORT, 'activity events are append-only');
END;

CREATE TABLE health_store (
    component TEXT PRIMARY KEY NOT NULL CHECK (length(component) BETWEEN 1 AND 64),
    status TEXT NOT NULL CHECK (status IN ('HEALTHY', 'DEGRADED', 'UNHEALTHY')),
    heartbeat_at TEXT NOT NULL,
    correlation_id TEXT,
    trace_id TEXT,
    cause TEXT,
    phase TEXT
);
