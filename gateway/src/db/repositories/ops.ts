/**
 * ops 聚合查询 — 运营仪表盘（ops-dashboard.md Phase 1）
 *
 * 只读聚合，无写操作。供 GET /api/v1/ops/overview 使用。
 * 时间字段依赖 pool 的 timestamptz type parser（ISO 8601 带 Z），直接透传。
 */

import { query, queryOne } from "../pool.js";
import type { FeedbackStatus } from "./feedback.js";
import type { AppRelease } from "./app-release.js";

/** 全部 7 个反馈状态（byStatus 必须覆盖全键，缺省补 0） */
export const FEEDBACK_STATUSES: readonly FeedbackStatus[] = [
  "received",
  "duplicate",
  "fixing",
  "fixed_pending_release",
  "awaiting_confirm",
  "closed",
  "reopened",
];

export interface RecentFeedbackRow {
  id: string;
  title: string | null;
  description: string;
  source: "in-app" | "sentry";
  severity: string | null;
  status: FeedbackStatus;
  github_issue: number | null;
  created_at: string;
}

export interface FeedbackOverview {
  /** 各状态数量，键覆盖全部 7 个 FeedbackStatus */
  byStatus: Record<FeedbackStatus, number>;
  totals: { total: number; inApp: number; sentry: number; linkedIssue: number };
  /** 最近 N 条，按 created_at 倒序 */
  recent: RecentFeedbackRow[];
}

export interface UsageMetrics {
  totalUsers: number;
  activeUsers7d: number;
  totalRecords: number;
  recordsLast24h: number;
}

/** 反馈漏斗：状态分布 + 总量 + 最近反馈（默认 20 条） */
export async function getFeedbackOverview(recentLimit = 20): Promise<FeedbackOverview> {
  const [statusRows, totalsRow, recent] = await Promise.all([
    query<{ status: FeedbackStatus; count: number }>(
      `SELECT status, COUNT(*)::int AS count FROM feedback GROUP BY status`,
    ),
    queryOne<{ total: number; in_app: number; sentry: number; linked_issue: number }>(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE source = 'in-app')::int AS in_app,
              COUNT(*) FILTER (WHERE source = 'sentry')::int AS sentry,
              COUNT(github_issue)::int AS linked_issue
         FROM feedback`,
    ),
    query<RecentFeedbackRow>(
      `SELECT id, title, description, source, severity, status, github_issue, created_at
         FROM feedback ORDER BY created_at DESC LIMIT $1`,
      [recentLimit],
    ),
  ]);

  // 零填充：DB 只返回有数据的 status，接口约定要求覆盖全部 7 个键
  const byStatus = Object.fromEntries(
    FEEDBACK_STATUSES.map((s) => [s, 0]),
  ) as Record<FeedbackStatus, number>;
  for (const row of statusRows) {
    if (row.status in byStatus) byStatus[row.status] = Number(row.count);
  }

  return {
    byStatus,
    totals: {
      total: Number(totalsRow?.total ?? 0),
      inApp: Number(totalsRow?.in_app ?? 0),
      sentry: Number(totalsRow?.sentry ?? 0),
      linkedIssue: Number(totalsRow?.linked_issue ?? 0),
    },
    recent,
  };
}

/** 最近发版（默认 10 条，按 created_at 倒序 — spec 接口约定，与 appReleaseRepo.listAll 的 version_code 序不同） */
export async function listRecentReleases(limit = 10): Promise<AppRelease[]> {
  return query<AppRelease>(
    `SELECT * FROM app_release ORDER BY created_at DESC LIMIT $1`,
    [limit],
  );
}

/** 核心使用指标：用户总数 / 7 日活跃（有 record 的去重用户）/ 记录总数 / 24h 新增 */
export async function getUsageMetrics(): Promise<UsageMetrics> {
  const [users, active, records, recent] = await Promise.all([
    queryOne<{ c: number }>(`SELECT COUNT(*)::int AS c FROM app_user`),
    queryOne<{ c: number }>(
      `SELECT COUNT(DISTINCT user_id)::int AS c FROM record
        WHERE created_at >= now() - interval '7 days'`,
    ),
    queryOne<{ c: number }>(`SELECT COUNT(*)::int AS c FROM record`),
    queryOne<{ c: number }>(
      `SELECT COUNT(*)::int AS c FROM record
        WHERE created_at >= now() - interval '24 hours'`,
    ),
  ]);

  return {
    totalUsers: Number(users?.c ?? 0),
    activeUsers7d: Number(active?.c ?? 0),
    totalRecords: Number(records?.c ?? 0),
    recordsLast24h: Number(recent?.c ?? 0),
  };
}
