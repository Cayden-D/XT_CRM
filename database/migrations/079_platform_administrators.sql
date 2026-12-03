-- System administration is an explicit account capability, separate from workspace roles and 1688 grants.
BEGIN;
ALTER TABLE users ADD COLUMN is_platform_admin boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN users.is_platform_admin IS '系统管理员，可用系统密码登录并显式选择任意工作区；不授予或转移1688店铺授权';
CREATE UNIQUE INDEX users_platform_admin_email_unique ON users(email)
  WHERE is_platform_admin AND deleted_at IS NULL;
COMMIT;
