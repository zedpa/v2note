/**
 * 反馈超时自动关闭 — gateway/src/jobs/feedback-auto-close.ts
 *
 * spec: feedback-loop.md 场景 3.3
 * awaiting_confirm 超过 14 天（以 status_at 起算）→ closed(timeout)，
 * 关联 Issue 追加「超时未确认，自动关闭」评论。
 *
 * 节拍复用既有 scheduler 模式（参照 sweep-stale-records）；
 * 单条 UPDATE 由 PG 行锁保证多实例并发幂等。
 */
import { query } from "../db/pool.js";
import { addIssueComment } from "../lib/github.js";

/** 默认超时：14 天 */
const DEFAULT_TIMEOUT_DAYS = 14;
/** 默认检查周期：24 小时 */
const DEFAULT_SWEEP_MS = 24 * 60 * 60 * 1000;

export function getFeedbackAutoCloseDays(): number {
  const env = Number(process.env.FEEDBACK_AUTOCLOSE_DAYS);
  return Number.isFinite(env) && env > 0 ? env : DEFAULT_TIMEOUT_DAYS;
}

export function getFeedbackAutoCloseIntervalMs(): number {
  const env = Number(process.env.FEEDBACK_AUTOCLOSE_SWEEP_MS);
  return Number.isFinite(env) && env > 0 ? env : DEFAULT_SWEEP_MS;
}

/**
 * 关闭一轮超时未确认的反馈。返回关闭数量。
 * 幂等：已是 closed 的行不再匹配 WHERE。
 */
export async function closeTimedOutFeedback(
  days: number = getFeedbackAutoCloseDays(),
): Promise<{ closed: number }> {
  const rows = await query<{ id: string; github_issue: number | null }>(
    `UPDATE feedback
        SET status = 'closed', close_reason = 'timeout',
            status_at = now(), updated_at = now()
      WHERE status = 'awaiting_confirm'
        AND status_at < now() - ($1 || ' days')::interval
      RETURNING id, github_issue`,
    [days],
  );

  for (const row of rows) {
    if (row.github_issue != null) {
      try {
        await addIssueComment(row.github_issue, "⏰ 用户 14 天未确认，超时未确认，自动关闭。");
      } catch (err: any) {
        console.warn(`[feedback-auto-close] comment failed for issue #${row.github_issue}: ${err.message}`);
      }
    }
  }

  if (rows.length > 0) {
    console.log(`[feedback-auto-close] closed ${rows.length} timed-out feedback (days=${days})`);
  }
  return { closed: rows.length };
}

let timer: NodeJS.Timeout | null = null;

/** 启动周期性检查。多次调用会替换上一个 timer。 */
export function startFeedbackAutoCloseJob(): void {
  if (timer) clearInterval(timer);
  const intervalMs = getFeedbackAutoCloseIntervalMs();
  // 启动时立即执行一次，随后按 interval 周期触发
  closeTimedOutFeedback().catch((e) =>
    console.warn(`[feedback-auto-close] initial run error: ${e.message}`),
  );
  timer = setInterval(() => {
    closeTimedOutFeedback().catch((e) =>
      console.warn(`[feedback-auto-close] periodic run error: ${e.message}`),
    );
  }, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  console.log(`[feedback-auto-close] scheduler started: every ${intervalMs}ms`);
}

/** 停止（主要供测试使用） */
export function stopFeedbackAutoCloseJob(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
