BEGIN;

CREATE TABLE opcpay_credit_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES users(id),
  owner_user_id uuid NOT NULL REFERENCES users(id),
  action_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('purchase', 'redeem')),
  status text NOT NULL DEFAULT 'pending',
  sku_id varchar(128),
  price_version integer,
  callback_url text,
  purchase_url text,
  purchase_qr_url text,
  expires_at timestamptz,
  amount integer,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, actor_id, kind, action_id),
  CHECK (
    (kind='purchase' AND sku_id IS NOT NULL AND price_version IS NOT NULL AND amount IS NULL AND reason IS NULL
      AND status IN ('pending', 'ready', 'failed'))
    OR
    (kind='redeem' AND sku_id IS NULL AND amount IS NOT NULL AND amount BETWEEN 1 AND 99999999 AND reason IS NOT NULL
      AND status IN ('pending', 'confirmed', 'delivered', 'failed'))
  )
);

CREATE UNIQUE INDEX idx_opcpay_credit_pending
  ON opcpay_credit_operations (tenant_id, actor_id, kind)
  WHERE status IN ('pending', 'confirmed');

ALTER TABLE team_credit_ledger
  DROP CONSTRAINT team_credit_ledger_reason_check,
  ADD CONSTRAINT team_credit_ledger_reason_check CHECK (reason IN ('adjust', 'publish', 'refund', 'recharge'));
CREATE UNIQUE INDEX idx_team_credit_recharge_receipt ON team_credit_ledger(ref_id) WHERE reason='recharge';

COMMENT ON TABLE opcpay_credit_operations IS '一人付购买意图和积分转入记录；id 同时是上游幂等编号，购买入口状态不代表付款状态';
COMMIT;
