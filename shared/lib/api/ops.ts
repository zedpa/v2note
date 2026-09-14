/**
 * 运营仪表盘 API — ops-dashboard.md 接口约定
 * GET /api/v1/ops/overview（管理员 JWT 或内部 token）
 */
import { api } from "../api";

export type FeedbackStatus =
  | "received"
  | "duplicate"
  | "fixing"
  | "fixed_pending_release"
  | "awaiting_confirm"
  | "closed"
  | "reopened";

export interface OpsOverview {
  feedback: {
    /** 各状态数量，键覆盖全部 7 个 FeedbackStatus */
    byStatus: Record<FeedbackStatus, number>;
    totals: { total: number; inApp: number; sentry: number; linkedIssue: number };
    /** 最近 20 条，按 created_at 倒序 */
    recent: Array<{
      id: string;
      title: string | null;
      description: string;
      source: "in-app" | "sentry";
      severity: string | null;
      status: FeedbackStatus;
      githubIssue: number | null;
      /** ISO 8601 带 Z */
      createdAt: string;
    }>;
  };
  /** 最近 10 条发版，按 created_at 倒序 */
  releases: Array<{
    id: string;
    version: string;
    versionCode: number;
    platform: string;
    releaseType: string;
    isActive: boolean;
    createdAt: string;
  }>;
  metrics: {
    totalUsers: number;
    activeUsers7d: number;
    totalRecords: number;
    recordsLast24h: number;
  };
}

export async function fetchOpsOverview(): Promise<OpsOverview> {
  return api.get("/api/v1/ops/overview");
}
