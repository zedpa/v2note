-- ============================================================
-- 075: record.status 约束增加 'pending_retry'
--
-- 背景：
--   spec recording-resilience.md（2026-04-23 completed）引入了 status='pending_retry'
--   语义 ——「失败时前端创建占位 record，等待用户/系统重试」。
--   shared/lib/capture-push.ts、gateway/src/routes/records.ts 均已实现写入此状态，
--   但当时遗漏了对应的 schema migration。
--
-- 现象：
--   带 audioLocalId 的录音 POST /api/v1/records 100% 触发：
--     ERROR: new row for relation "record" violates check constraint "record_status_check"
--     status='pending_retry' not in {uploading,uploaded,processing,completed,failed}
--   sync-orchestrator 把这个 500 当作「通道异常」→ SyncStatusBanner 弹出，
--   用户感觉是「无法连接网络」，实际所有网络层 OK。
--
-- 修复：DROP 旧约束 + 重建包含 'pending_retry' 的新约束。
-- ============================================================

ALTER TABLE record DROP CONSTRAINT IF EXISTS record_status_check;

ALTER TABLE record ADD CONSTRAINT record_status_check
  CHECK (status = ANY (ARRAY[
    'uploading'::text,
    'uploaded'::text,
    'processing'::text,
    'completed'::text,
    'failed'::text,
    'pending_retry'::text
  ]));
