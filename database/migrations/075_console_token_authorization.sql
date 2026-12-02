BEGIN;
-- Console multi-user tokens are access tokens managed by the platform, with no OAuth refresh/expiry metadata.
ALTER TABLE integration_1688_connections
  ADD COLUMN authorization_type text NOT NULL DEFAULT 'oauth' CHECK (authorization_type IN ('oauth','console_token')),
  ALTER COLUMN access_expires_at DROP NOT NULL,
  ADD CONSTRAINT product_connection_token_expiry CHECK (
    (authorization_type='oauth' AND access_expires_at IS NOT NULL) OR
    (authorization_type='console_token' AND access_expires_at IS NULL AND refresh_expires_at IS NULL));
ALTER TABLE integration_1688_perf_connections
  ADD COLUMN authorization_type text NOT NULL DEFAULT 'oauth' CHECK (authorization_type IN ('oauth','console_token')),
  ALTER COLUMN access_expires_at DROP NOT NULL,
  ADD CONSTRAINT perf_connection_token_expiry CHECK (
    (authorization_type='oauth' AND access_expires_at IS NOT NULL) OR
    (authorization_type='console_token' AND access_expires_at IS NULL AND refresh_expires_at IS NULL));
COMMENT ON COLUMN integration_1688_connections.authorization_type IS 'oauth: 网页授权及自动刷新；console_token: 多用户授权控制台访问 Token，平台管理有效期';
COMMIT;
