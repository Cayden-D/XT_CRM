BEGIN;

ALTER TABLE opcpay_credit_operations
  ADD COLUMN checkout_points integer CHECK (checkout_points BETWEEN 1 AND 99999999),
  ADD COLUMN payment_status text CHECK (payment_status IN ('pending', 'unconfirmed', 'paid', 'refunded', 'review', 'closed')),
  ADD COLUMN payment_checked_at timestamptz,
  ADD COLUMN payment_trade_no text,
  ADD COLUMN next_check_at timestamptz,
  ADD COLUMN purchase_id uuid REFERENCES opcpay_credit_operations(id) ON DELETE CASCADE,
  ADD CONSTRAINT opcpay_checkout_fields_check CHECK (
    (kind='purchase' AND purchase_id IS NULL)
    OR (kind='redeem' AND checkout_points IS NULL AND payment_status IS NULL AND payment_trade_no IS NULL)
  ),
  ADD CONSTRAINT opcpay_purchase_redemption_unique UNIQUE (purchase_id);

CREATE UNIQUE INDEX idx_opcpay_payment_trade ON opcpay_credit_operations(payment_trade_no)
  WHERE payment_trade_no IS NOT NULL;
CREATE INDEX idx_opcpay_next_check ON opcpay_credit_operations(next_check_at) WHERE next_check_at IS NOT NULL;

-- Resume historical purchase entries and the redemptions users already requested.
-- Historical package amounts and potential prior transfers are verified before any new debit.
UPDATE opcpay_credit_operations SET next_check_at=now()
WHERE (kind='purchase' AND status='ready') OR (kind='redeem' AND status IN ('pending','confirmed'));
COMMIT;
