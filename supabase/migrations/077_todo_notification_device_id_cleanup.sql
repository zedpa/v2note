-- ============================================================
-- 077: 解除 todo / notification 对 device 表的强依赖（device_id 残留清理）
--
-- 背景：
--   项目已全面迁移到 user_id 身份模型（fix-remove-device-id、fix-device-id-cleanup），
--   但 044_identity_cleanup.sql 清理 notebook/soul/ai_diary 等表的身份字段时，
--   遗漏了 todo 表（034_todo_ownership.sql 引入的 todo.device_id NOT NULL +
--   外键 todo_device_id_fkey REFERENCES device(id)）和 notification 表
--   （032_notifications.sql 的 notification.device_id NOT NULL REFERENCES device(id)）。
--
-- 现象：
--   1. record.device_id 为 null（新模型常态）时，认知层回退用 user_id 充当 device_id，
--      而 device 表无此记录，待办写入触发：
--        insert or update on table "todo" violates foreign key constraint
--        "todo_device_id_fkey" — Key (device_id)=(<user_id>) is not present in table "device"
--      结果：AI 提取出的待办无法落库。
--   2. proactive 通知 persistNotification 写入时 device_id 为 null，触发：
--        null value in column "device_id" of relation "notification"
--        violates not-null constraint
--      结果：通知无法持久化（仅 warn 不中断）。
--
-- 修复：
--   解除两表对 device 的强约束。device_id 列保留（存量数据的悬空值不 backfill，
--   仅解除约束即可消除报错），身份统一由 user_id 承载。
--   对齐 044_identity_cleanup 的设计意图与 066_record_device_id_nullable。
-- ============================================================

-- todo
ALTER TABLE todo ALTER COLUMN device_id DROP NOT NULL;
ALTER TABLE todo DROP CONSTRAINT IF EXISTS todo_device_id_fkey;

-- notification（同类遗漏）
ALTER TABLE notification ALTER COLUMN device_id DROP NOT NULL;
ALTER TABLE notification DROP CONSTRAINT IF EXISTS notification_device_id_fkey;
