-- Persist scheduled delivery times as UTC. The IANA timezone records the user-facing
-- calendar context; the sender only compares scheduled_at against the UTC clock.
ALTER TABLE jobs ADD COLUMN scheduled_at TEXT;
ALTER TABLE jobs ADD COLUMN schedule_timezone TEXT;

CREATE INDEX idx_jobs_schedule_due
    ON jobs(status, scheduled_at, created_at, id)
    WHERE status = 'QUEUED';

CREATE TRIGGER jobs_schedule_pair_insert
BEFORE INSERT ON jobs
WHEN (NEW.scheduled_at IS NULL) != (NEW.schedule_timezone IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'scheduled_at and schedule_timezone must be set together');
END;

CREATE TRIGGER jobs_schedule_pair_update
BEFORE UPDATE OF scheduled_at, schedule_timezone ON jobs
WHEN (NEW.scheduled_at IS NULL) != (NEW.schedule_timezone IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'scheduled_at and schedule_timezone must be set together');
END;
