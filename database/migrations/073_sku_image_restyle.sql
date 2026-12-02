BEGIN;

ALTER TABLE image_workshop_settings ADD COLUMN auto_restyle_sku boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN image_workshop_settings.auto_restyle_sku IS '采集自动上架时微调 SKU 图的排版和背景；保持商品及规格一致，默认关闭';

ALTER TABLE image_assets DROP CONSTRAINT image_assets_operation_check;
ALTER TABLE image_assets ADD CONSTRAINT image_assets_operation_check CHECK (operation IN (
  'upload','white_bg','background','resize','suite_hero','suite_white','suite_scene','suite_detail','suite_model','suite_selling','suite_spec',
  'detail_poster','detail_advantages','detail_features','sku_restyle'
));
CREATE UNIQUE INDEX idx_image_assets_sku_batch_source ON image_assets(batch_id,source_url) WHERE operation='sku_restyle';

COMMIT;
