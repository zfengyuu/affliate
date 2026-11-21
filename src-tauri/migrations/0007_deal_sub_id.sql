-- The sub_id is present only after an explicit, validated draft conversion.
-- Ingested/legacy deals remain NULL; never derive it from source URL query values.
ALTER TABLE deals ADD COLUMN sub_id TEXT
    CHECK (sub_id IS NULL OR (length(sub_id) BETWEEN 1 AND 64 AND sub_id NOT GLOB '*[^A-Za-z0-9_-]*'));

CREATE INDEX idx_deals_sub_id ON deals(sub_id) WHERE sub_id IS NOT NULL;
