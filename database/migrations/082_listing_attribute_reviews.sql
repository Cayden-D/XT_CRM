BEGIN;
CREATE TABLE integration_1688_attribute_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 listing_id uuid NOT NULL REFERENCES integration_1688_listings(id) ON DELETE CASCADE,
 connection_id uuid NOT NULL REFERENCES integration_1688_connections(id) ON DELETE CASCADE,
 actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
 status text NOT NULL CHECK(status IN ('analyzing','review','applying','applied','unknown','failed','stale')),
 revision integer NOT NULL DEFAULT 1,
 scene text NOT NULL CHECK(scene IN ('cbu','popular','industry','processing')),
 cat_id text,
 schema_hash text,
 proposals jsonb NOT NULL DEFAULT '[]',
 report jsonb NOT NULL DEFAULT '{}',
 selected_names jsonb NOT NULL DEFAULT '[]',
 message text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX integration_1688_attribute_reviews_busy ON integration_1688_attribute_reviews(listing_id) WHERE status IN ('analyzing','applying','unknown');
CREATE INDEX integration_1688_attribute_reviews_latest ON integration_1688_attribute_reviews(tenant_id,listing_id,created_at DESC);
COMMENT ON TABLE integration_1688_attribute_reviews IS '在售商品属性补齐建议；逐项确认后仅增量提交 catProp，未知结果禁止自动重发';
CREATE TABLE integration_1688_category_rule_checks (
 connection_id uuid NOT NULL REFERENCES integration_1688_connections(id) ON DELETE CASCADE,
 cat_id text NOT NULL,
 scene text NOT NULL,
 schema_hash text NOT NULL,
 rule_data jsonb NOT NULL,
 changes jsonb NOT NULL DEFAULT '{}',
 checked_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(connection_id,cat_id,scene)
);
COMMENT ON TABLE integration_1688_category_rule_checks IS '按店铺/类目/场景记录规则版本及变化；不含已有商品属性值';
COMMIT;
