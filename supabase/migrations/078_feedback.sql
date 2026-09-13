-- 078_feedback.sql — 反馈闭环 Phase 1：feedback 表
-- spec: feedback-loop.md 接口约定 / 数据模型
-- 用户反馈落库 + 状态机（received → fixing → fixed_pending_release → awaiting_confirm → closed）

CREATE TABLE IF NOT EXISTS feedback (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid REFERENCES app_user(id) ON DELETE CASCADE,  -- 可空：sentry 来源无用户
  source          text NOT NULL DEFAULT 'in-app' CHECK (source IN ('in-app','sentry')),
  description     text NOT NULL,
  category        text NOT NULL DEFAULT 'bug',   -- bug | feature | question | other
  platform        text,
  title           text,                          -- 分诊生成的标题
  title_embedding vector(1024),                  -- 全局去重用，与 record/wiki_page 同维度
  severity        text,                          -- P0/P1/P2/P3
  domain          text,                          -- 模块域
  status          text NOT NULL DEFAULT 'received' CHECK (status IN (
    'received','duplicate','fixing','fixed_pending_release',
    'awaiting_confirm','closed','reopened')),
  close_reason    text CHECK (close_reason IN (
    'user_confirmed','timeout','wontfix','manual')),  -- 仅 closed 时有值
  github_issue    integer,                       -- 关联 issue number；重复条目同样记录，可空
  duplicate_of    uuid REFERENCES feedback(id) ON DELETE SET NULL,
  fix_version     text,                          -- 修复进入的版本号
  status_at       timestamptz NOT NULL DEFAULT now(),  -- 当前状态进入时间
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_feedback_user ON feedback(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_issue ON feedback(github_issue) WHERE github_issue IS NOT NULL;
