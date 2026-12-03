BEGIN;
CREATE TABLE catalog_quotation_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name varchar(80) NOT NULL,
  header jsonb NOT NULL CHECK (jsonb_typeof(header)='object'),
  is_default boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX catalog_quotation_one_default ON catalog_quotation_templates(tenant_id) WHERE is_default;
CREATE INDEX catalog_quotation_templates_tenant ON catalog_quotation_templates(tenant_id,created_at);
COMMENT ON TABLE catalog_quotation_templates IS '工作区报价单公司抬头；Logo为经过验证缩放的PNG，不依赖外部链接';
COMMIT;
