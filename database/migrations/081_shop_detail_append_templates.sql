BEGIN;
CREATE TABLE shop_detail_append_settings (
 connection_id uuid PRIMARY KEY REFERENCES integration_1688_connections(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE shop_detail_append_images (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 connection_id uuid NOT NULL REFERENCES integration_1688_connections(id) ON DELETE CASCADE,
 name varchar(80) NOT NULL,
 photo_url text NOT NULL,
 width integer NOT NULL CHECK(width>0),height integer NOT NULL CHECK(height>0),
 position integer NOT NULL CHECK(position>=0),enabled boolean NOT NULL DEFAULT true,
 created_by uuid REFERENCES users(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(connection_id,position)
);
COMMENT ON TABLE shop_detail_append_settings IS '店铺独立的详情尾部图片模板；发布时追加，不修改产品原图和已发布商品';
COMMENT ON COLUMN shop_detail_append_images.photo_url IS '经过实际上传至本 connection_id 店铺相册返回的阿里图片 URL，不接受客户端 URL';
COMMIT;
