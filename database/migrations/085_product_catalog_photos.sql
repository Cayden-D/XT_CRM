BEGIN;

CREATE TABLE product_catalog_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  product_id uuid REFERENCES products(id) ON DELETE CASCADE,
  listing_id uuid REFERENCES integration_1688_listings(id) ON DELETE CASCADE,
  image_id uuid NOT NULL REFERENCES product_library_images(id) ON DELETE CASCADE,
  cover_set_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(product_id,listing_id)=1),
  UNIQUE(product_id,image_id),
  UNIQUE(listing_id,image_id)
);

CREATE INDEX idx_catalog_photos_tenant ON product_catalog_photos(tenant_id);
CREATE UNIQUE INDEX idx_catalog_cover_product ON product_catalog_photos(product_id)
  WHERE product_id IS NOT NULL AND cover_set_at IS NOT NULL;
CREATE UNIQUE INDEX idx_catalog_cover_listing ON product_catalog_photos(listing_id)
  WHERE listing_id IS NOT NULL AND cover_set_at IS NOT NULL;

COMMIT;
