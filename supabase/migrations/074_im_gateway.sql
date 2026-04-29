-- IM 平台网关 — 数据模型
-- spec: im-gateway.md Phase 1

-- 1. IM 绑定关系表
CREATE TABLE IF NOT EXISTS im_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  platform text NOT NULL,             -- 'telegram' | 'wechat_mp' | 'feishu' | ...
  platform_uid text NOT NULL,         -- 平台侧用户 ID
  platform_chat_id text,              -- DM 会话 ID（用于推送）
  bound_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, platform_uid)     -- 一个平台账号只能绑定一个 V2Note 用户
);

-- RLS: 用户只能看到和操作自己的绑定
ALTER TABLE im_bindings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "users_own_bindings" ON im_bindings
  USING (user_id = auth.uid());

-- 索引: 按 user_id 查询
CREATE INDEX IF NOT EXISTS idx_im_bindings_user_id ON im_bindings (user_id);

-- 2. 绑定码表（仅服务端访问，不需要 RLS）
CREATE TABLE IF NOT EXISTS im_binding_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_user(id),
  platform text NOT NULL,
  code text NOT NULL,
  expires_at timestamptz NOT NULL,
  used boolean DEFAULT false,
  created_at timestamptz DEFAULT now()
);

-- 索引: 按 code 查询有效绑定码
CREATE INDEX IF NOT EXISTS idx_im_binding_codes_code ON im_binding_codes (code) WHERE used = false;

-- 3. 推送偏好表
CREATE TABLE IF NOT EXISTS im_push_preferences (
  user_id uuid PRIMARY KEY REFERENCES app_user(id) ON DELETE CASCADE,
  enabled boolean DEFAULT true,
  preferred_platform text,
  briefing_enabled boolean DEFAULT true,
  reminder_enabled boolean DEFAULT true,
  level text DEFAULT 'all'            -- 'all' | 'important' | 'none'
);
