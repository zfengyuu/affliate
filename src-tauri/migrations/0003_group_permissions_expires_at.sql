-- Source consent expires explicitly. Existing rows remain NULL and fail closed.
ALTER TABLE group_permissions ADD COLUMN expires_at TEXT;

CREATE INDEX idx_group_permissions_account_scope
    ON group_permissions(account_id, channel, group_id);
