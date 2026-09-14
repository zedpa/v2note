/**
 * 僵尸 record 超时清扫 — gateway/src/jobs/sweep-stale-records.ts
 *
 * spec: fix-oss-image-traffic-storm.md 场景 3、行为 3
 * spec: fix-processing-stuck.md 场景 2.1/2.2/2.3（分流精细化）
 *
 * 场景：record.status IN ('uploading','processing') 但 updated_at 超龄
 * 分流转置：
 *   - uploading 僵尸（30min 阈值）→ failed（现状不变）
 *   - processing 僵尸（10min 阈值）无 transcript → pending_retry（本地音频可重试恢复）
 *   - processing 僵尸（10min 阈值）有 transcript → failed（内容已可见，仅标记失败）
 * 单条 SQL 由 PG 行锁保证多实例并发幂等。
 *
 * 节拍：SWEEP_MS（默认 10 分钟）周期触发；E2E 模式下 env 压缩到秒级
 * 阈值：STALE_THRESHOLD_MS（uploading，默认 30 分钟）；
 *       STALE_PROCESSING_THRESHOLD_MS（processing，默认 10 分钟）
 */
import { query } from "../db/pool.js";

/** 默认清扫周期：10 分钟 */
const DEFAULT_SWEEP_MS = 10 * 60 * 1000;
/** 默认 uploading 阈值：30 分钟 */
const DEFAULT_THRESHOLD_MS = 30 * 60 * 1000;
/** 默认 processing 阈值：10 分钟（fix-processing-stuck：卡住尽快翻转可重试） */
const DEFAULT_PROCESSING_THRESHOLD_MS = 10 * 60 * 1000;

export function getSweepIntervalMs(): number {
  const env = Number(process.env.STALE_SWEEP_MS);
  return Number.isFinite(env) && env > 0 ? env : DEFAULT_SWEEP_MS;
}

export function getStaleThresholdMs(): number {
  const env = Number(process.env.STALE_THRESHOLD_MS);
  return Number.isFinite(env) && env > 0 ? env : DEFAULT_THRESHOLD_MS;
}

export function getStaleProcessingThresholdMs(): number {
  const env = Number(process.env.STALE_PROCESSING_THRESHOLD_MS);
  return Number.isFinite(env) && env > 0 ? env : DEFAULT_PROCESSING_THRESHOLD_MS;
}

/**
 * 清扫一次。返回被翻置的 record 数量（pending_retry + failed 合计）。
 * 纯 SQL UPDATE；多实例并发调用幂等（行已被翻置的再次匹配是 no-op）。
 *
 * @param thresholdMs uploading 阈值（默认 30min，env STALE_THRESHOLD_MS）
 * @param processingThresholdMs processing 阈值（默认 10min，env STALE_PROCESSING_THRESHOLD_MS）
 */
export async function sweepStaleRecords(
  thresholdMs: number = getStaleThresholdMs(),
  processingThresholdMs: number = getStaleProcessingThresholdMs(),
): Promise<{ swept: number }> {
  const uploadSeconds = Math.max(1, Math.floor(thresholdMs / 1000));
  const processingSeconds = Math.max(1, Math.floor(processingThresholdMs / 1000));
  const rows = await query(
    `UPDATE record r
        SET status = CASE
              WHEN r.status = 'processing'
                   AND NOT EXISTS (SELECT 1 FROM transcript t WHERE t.record_id = r.id)
                THEN 'pending_retry'
              ELSE 'failed'
            END,
            updated_at = now()
      WHERE (r.status = 'uploading' AND r.updated_at < now() - ($1 || ' seconds')::interval)
         OR (r.status = 'processing' AND r.updated_at < now() - ($2 || ' seconds')::interval)
      RETURNING r.id`,
    [uploadSeconds, processingSeconds],
  );
  const swept = Array.isArray(rows) ? rows.length : 0;
  if (swept > 0) {
    console.log(`[sweep-stale-records] swept ${swept} stale records (uploading=${uploadSeconds}s, processing=${processingSeconds}s)`);
  }
  return { swept };
}

let timer: NodeJS.Timeout | null = null;

/** 启动周期性清扫任务。多次调用会替换上一个 timer。 */
export function startStaleRecordSweeper(): void {
  if (timer) clearInterval(timer);
  const intervalMs = getSweepIntervalMs();
  // 启动时立即执行一次，随后按 interval 周期触发
  sweepStaleRecords().catch((e) =>
    console.warn(`[sweep-stale-records] initial sweep error: ${e.message}`),
  );
  timer = setInterval(() => {
    sweepStaleRecords().catch((e) =>
      console.warn(`[sweep-stale-records] periodic sweep error: ${e.message}`),
    );
  }, intervalMs);
  // 让进程能正常退出
  if (typeof timer.unref === "function") timer.unref();
  console.log(`[sweep-stale-records] scheduler started: every ${intervalMs}ms`);
}

/** 停止（主要供测试使用） */
export function stopStaleRecordSweeper(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
