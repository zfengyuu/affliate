CREATE TABLE shopee_report_grants (
    profile_id TEXT PRIMARY KEY REFERENCES affiliate_profiles(id) ON DELETE RESTRICT,
    affiliate_id TEXT NOT NULL,
    credential_ref TEXT NOT NULL UNIQUE,
    granted_at TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
);

CREATE TABLE shopee_report_rows (
    profile_id TEXT NOT NULL REFERENCES affiliate_profiles(id) ON DELETE CASCADE,
    affiliate_id TEXT NOT NULL,
    report_source TEXT NOT NULL CHECK (report_source IN ('CONVERSION', 'VALIDATED')),
    conversion_id TEXT NOT NULL,
    purchase_time INTEGER NOT NULL CHECK (purchase_time > 0),
    net_commission TEXT NOT NULL,
    imported_at TEXT NOT NULL,
    range_from INTEGER NOT NULL,
    range_to INTEGER NOT NULL,
    validation_id TEXT,
    PRIMARY KEY (profile_id, report_source, conversion_id),
    CHECK (range_from > 0 AND range_from <= purchase_time AND purchase_time < range_to),
    CHECK ((report_source = 'VALIDATED') = (validation_id IS NOT NULL))
);

CREATE INDEX shopee_report_rows_by_purchase
    ON shopee_report_rows (profile_id, purchase_time DESC, report_source, conversion_id);
