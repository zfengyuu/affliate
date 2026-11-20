-- Account/group scoped indexes for bounded inbound content and product dedupe.
CREATE INDEX idx_source_messages_account_group_content_received
    ON source_messages(account_id, group_id, content_hash, received_at);

CREATE INDEX idx_deals_product_source_message
    ON deals(shop_id, item_id, display_model_id, source_message_id);
