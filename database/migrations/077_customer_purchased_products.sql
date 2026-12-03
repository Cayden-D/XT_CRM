BEGIN;
-- Historical offer -> local product mapping, shared by all customers of that shop. Live platform bindings take priority.
CREATE TABLE customer_order_product_bindings (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES integration_1688_perf_connections(id) ON DELETE CASCADE,
  offer_id text NOT NULL CHECK (offer_id ~ '^[0-9]{1,30}$'),
  product_id uuid REFERENCES products(id) ON DELETE SET NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connection_id,offer_id)
);
CREATE INDEX idx_customer_order_product_target ON customer_order_product_bindings(tenant_id,product_id) WHERE product_id IS NOT NULL;
CREATE INDEX idx_perf_order_item_products ON perf_orders USING gin(items jsonb_path_ops);
COMMENT ON TABLE customer_order_product_bindings IS '历史订单商品关联系统产品；不改平台商品、订单快照或 SKU；解除关联保留版本防止覆盖';
COMMIT;
