-- 076: daily_briefing 收敛为纯 user_id 单路径
--
-- 背景：fix-remove-device-id / fix-device-id-cleanup 清理 deviceId 概念时漏掉了简报链路。
-- daily_briefing 仍保留 device_id 列 + 外键 + 唯一约束，导致 daily-loop 把 userId 塞进
-- device_id 列时触发 daily_briefing_device_id_fkey 外键违规，简报缓存写入 100% 失败。
--
-- 产品现状：应用已强制登录（无游客模式），所有简报一律按 user_id 归属。
-- 本迁移删除 device_id 残留，并把 user_id 升为 NOT NULL 唯一维度。
--
-- 幂等：全部使用 IF EXISTS / IF NOT EXISTS / DO 守卫，可重复执行。

-- 1. 删除 device_id 外键约束（userId 不在 device 表 → 违规根因）
ALTER TABLE daily_briefing DROP CONSTRAINT IF EXISTS daily_briefing_device_id_fkey;

-- 2. 删除 (device_id, briefing_date, briefing_type) 旧唯一约束
ALTER TABLE daily_briefing
  DROP CONSTRAINT IF EXISTS daily_briefing_device_id_briefing_date_briefing_type_key;

-- 3. 显式删除 009 建立的 device_id 索引（DROP COLUMN 会隐式级联，此处显式声明以示意图）
DROP INDEX IF EXISTS idx_daily_briefing_device_date;

-- 4. 删除 device_id 列（已确认无 VIEW 依赖；列上索引已在步骤 3 显式删除）
ALTER TABLE daily_briefing DROP COLUMN IF EXISTS device_id;

-- 5. 兜底清理无法归属的历史游客行（user_id IS NULL，无 device_id 后彻底无主）
DELETE FROM daily_briefing WHERE user_id IS NULL;

-- 6. user_id 升为 NOT NULL（先删 NULL 行，见步骤 5）
ALTER TABLE daily_briefing ALTER COLUMN user_id SET NOT NULL;

-- 7. 把 038 建立的 partial unique index 重建为普通 unique 约束
--    user_id 已 NOT NULL，partial 谓词 (WHERE user_id IS NOT NULL) 恒真，可简化为普通约束。
--    这样 upsert 的 ON CONFLICT 子句无需再带 WHERE 谓词（避免 ON CONFLICT 与 partial index 匹配陷阱）。
DROP INDEX IF EXISTS uniq_briefing_user_date_type;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'daily_briefing_user_id_briefing_date_briefing_type_key'
  ) THEN
    ALTER TABLE daily_briefing
      ADD CONSTRAINT daily_briefing_user_id_briefing_date_briefing_type_key
      UNIQUE (user_id, briefing_date, briefing_type);
  END IF;
END $$;
