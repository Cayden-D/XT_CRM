BEGIN;
-- Keep existing deployment ownership rules intact. This registry is optional in older installations.
CREATE TABLE IF NOT EXISTS tenant_1688_shops (
 ali_id text PRIMARY KEY,
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
 authorized_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tenant_1688_shops_tenant_lookup ON tenant_1688_shops(tenant_id);
COMMENT ON TABLE tenant_1688_shops IS '1688 店铺账号的工作区归属；手动新增与 Token 保存同事务提交，禁止跨工作区覆盖';
COMMIT;
