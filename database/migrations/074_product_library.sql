BEGIN;
ALTER TABLE products
  ADD COLUMN catalog_type text NOT NULL DEFAULT 'stock' CHECK (catalog_type IN ('stock','oem','odm','reference','other')),
  ADD COLUMN catalog_group varchar(120),
  ADD COLUMN supplier_name varchar(200),
  ADD COLUMN reference_url text,
  ADD COLUMN cost_price numeric(18,4) CHECK (cost_price >= 0),
  ADD COLUMN tax_fee numeric(18,4) CHECK (tax_fee >= 0),
  ADD COLUMN other_fee numeric(18,4) CHECK (other_fee >= 0),
  ADD COLUMN catalog_revision integer NOT NULL DEFAULT 0;
ALTER TABLE product_variants
  ADD COLUMN cost_price numeric(18,4) CHECK (cost_price >= 0),
  ADD COLUMN tax_fee numeric(18,4) CHECK (tax_fee >= 0),
  ADD COLUMN other_fee numeric(18,4) CHECK (other_fee >= 0);
CREATE INDEX idx_products_library_type ON products(tenant_id,catalog_type,catalog_group) WHERE deleted_at IS NULL;
CREATE FUNCTION increment_product_catalog_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.catalog_revision=OLD.catalog_revision+1;
  RETURN NEW;
END;
$$;
CREATE TRIGGER product_catalog_revision BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION increment_product_catalog_revision();
CREATE TABLE product_library_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  oss_key text NOT NULL UNIQUE,
  width integer NOT NULL,
  height integer NOT NULL,
  bytes integer NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_product_library_images_tenant ON product_library_images(tenant_id,created_at DESC);
COMMENT ON COLUMN products.catalog_group IS '用户维护的内部分类，与平台类目独立';
COMMENT ON COLUMN products.tax_fee IS '手动填写的单件税费金额，与售价相同币种；NULL 表示尚未核实';
COMMENT ON COLUMN product_variants.cost_price IS '单 SKU 成本；NULL 继承产品默认成本';
COMMIT;
