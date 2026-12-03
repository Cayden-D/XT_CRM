BEGIN;
-- A console token is already authorized by 1688. Saving it does not establish a platform account identity.
ALTER TABLE integration_1688_connections
  ALTER COLUMN ali_id DROP NOT NULL,
  ADD COLUMN token_fingerprint text,
  ADD CONSTRAINT product_connection_identity CHECK (ali_id IS NOT NULL OR authorization_type='console_token'),
  ADD CONSTRAINT product_token_fingerprint_format CHECK (token_fingerprint IS NULL OR token_fingerprint ~ '^[a-f0-9]{64}$');
CREATE UNIQUE INDEX product_console_token_unique ON integration_1688_connections(app_key,token_fingerprint)
  WHERE token_fingerprint IS NOT NULL;
COMMENT ON COLUMN integration_1688_connections.ali_id IS '已知的平台账号身份；直接保存控制台 Token 的新连接为 NULL，不推断或虚构账号 ID';
COMMENT ON COLUMN integration_1688_connections.token_fingerprint IS '应用内持久 Token 去重摘要，不向客户端或审计输出；历史连接更新 Token 时写入';
COMMIT;
