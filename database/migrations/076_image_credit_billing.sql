BEGIN;
-- Historical fixed-price movements keep their original amounts and no fabricated image counts.
ALTER TABLE team_credit_ledger
  ADD COLUMN image_count integer CHECK (image_count > 0),
  ADD COLUMN credits_per_image integer CHECK (credits_per_image > 0),
  ADD COLUMN image_asset_ids uuid[],
  ADD CONSTRAINT team_credit_image_snapshot CHECK (
    (image_count IS NULL AND credits_per_image IS NULL AND image_asset_ids IS NULL) OR
    (image_count IS NOT NULL AND credits_per_image IS NOT NULL AND image_asset_ids IS NOT NULL
      AND cardinality(image_asset_ids) = image_count AND abs(delta::bigint) = image_count::bigint * credits_per_image));
CREATE INDEX idx_team_credit_ledger_listing ON team_credit_ledger(tenant_id,ref_id,owner_user_id)
  WHERE reason IN ('publish','refund') AND ref_id IS NOT NULL;
COMMENT ON COLUMN team_credit_ledger.image_count IS '实际应用且出现在发布资料中的不同改动图片数；历史固定扣费记录为空';
COMMENT ON COLUMN team_credit_ledger.image_asset_ids IS '计费时的图片资产快照，重试及共用图片不重复计张';
COMMIT;
