/**
 * 运营仪表盘聚合查询 — 单元测试
 * spec: ops-dashboard.md 接口约定 + 边界条件（空数据零填充 / limit 20/10 / 指标口径）
 *
 * mock DB 层（pool.query/queryOne），验证 SQL 形状与结果归并逻辑。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../pool.js", () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  execute: vi.fn(),
}));

import { query, queryOne } from "../pool.js";
import { getFeedbackOverview, listRecentReleases, getUsageMetrics } from "./ops.js";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(query).mockReset();
  vi.mocked(queryOne).mockReset();
});

// ── getFeedbackOverview ──

describe("getFeedbackOverview", () => {
  function mockFeedbackQueries(opts?: {
    statusRows?: Array<{ status: string; count: number }>;
    totalsRow?: Record<string, number>;
    recentRows?: any[];
  }) {
    const statusRows = opts?.statusRows ?? [];
    const totalsRow = opts?.totalsRow ?? { total: 0, in_app: 0, sentry: 0, linked_issue: 0 };
    const recentRows = opts?.recentRows ?? [];
    vi.mocked(query).mockImplementation(async (sql: string) => {
      if (sql.includes("GROUP BY status")) return statusRows as any;
      if (sql.includes("FROM feedback")) return recentRows as any;
      throw new Error(`unexpected query: ${sql}`);
    });
    vi.mocked(queryOne).mockResolvedValue(totalsRow as any);
  }

  it("should_zero_fill_all_seven_statuses_when_db_returns_subset", async () => {
    mockFeedbackQueries({
      statusRows: [
        { status: "received", count: 3 },
        { status: "closed", count: 7 },
      ],
    });

    const overview = await getFeedbackOverview();

    expect(overview.byStatus).toEqual({
      received: 3,
      duplicate: 0,
      fixing: 0,
      fixed_pending_release: 0,
      awaiting_confirm: 0,
      closed: 7,
      reopened: 0,
    });
  });

  it("should_limit_recent_feedback_to_20_and_order_by_created_at_desc", async () => {
    mockFeedbackQueries();

    await getFeedbackOverview();

    const recentCall = vi.mocked(query).mock.calls.find(
      ([sql]) => (sql as string).includes("FROM feedback") && (sql as string).includes("LIMIT"),
    )!;
    expect(recentCall[0]).toContain("ORDER BY created_at DESC");
    expect(recentCall[1]).toEqual([20]);
  });

  it("should_map_totals_from_db_row", async () => {
    mockFeedbackQueries({ totalsRow: { total: 10, in_app: 6, sentry: 4, linked_issue: 2 } });

    const overview = await getFeedbackOverview();

    expect(overview.totals).toEqual({ total: 10, inApp: 6, sentry: 4, linkedIssue: 2 });
  });

  it("should_return_empty_recent_and_zero_totals_when_no_feedback", async () => {
    mockFeedbackQueries();

    const overview = await getFeedbackOverview();

    expect(overview.recent).toEqual([]);
    expect(overview.totals).toEqual({ total: 0, inApp: 0, sentry: 0, linkedIssue: 0 });
    expect(Object.values(overview.byStatus).every((n) => n === 0)).toBe(true);
  });
});

// ── listRecentReleases ──

describe("listRecentReleases", () => {
  it("should_query_releases_order_by_created_at_desc_limit_10", async () => {
    vi.mocked(query).mockResolvedValue([{ id: "rel-1" }] as any);

    const rows = await listRecentReleases();

    const [sql, params] = vi.mocked(query).mock.calls[0];
    expect(sql).toContain("FROM app_release");
    expect(sql).toContain("ORDER BY created_at DESC");
    expect(params).toEqual([10]);
    expect(rows).toEqual([{ id: "rel-1" }]);
  });
});

// ── getUsageMetrics ──

describe("getUsageMetrics", () => {
  it("should_aggregate_users_and_records_metrics", async () => {
    vi.mocked(queryOne).mockImplementation(async (sql: string) => {
      if (sql.includes("FROM app_user")) return { c: 42 } as any;
      if (sql.includes("DISTINCT user_id")) return { c: 17 } as any;
      if (sql.includes("24 hours")) return { c: 56 } as any;
      if (sql.includes("FROM record")) return { c: 1337 } as any;
      throw new Error(`unexpected query: ${sql}`);
    });

    const metrics = await getUsageMetrics();

    expect(metrics).toEqual({
      totalUsers: 42,
      activeUsers7d: 17,
      totalRecords: 1337,
      recordsLast24h: 56,
    });
  });

  it("should_use_7_day_window_for_active_users", async () => {
    vi.mocked(queryOne).mockResolvedValue({ c: 0 } as any);

    await getUsageMetrics();

    const activeCall = vi.mocked(queryOne).mock.calls.find(
      ([sql]) => (sql as string).includes("DISTINCT user_id"),
    )!;
    expect(activeCall[0]).toContain("7 days");
    expect(activeCall[0]).toContain("created_at");
  });

  it("should_return_zeros_when_tables_empty", async () => {
    vi.mocked(queryOne).mockResolvedValue({ c: 0 } as any);

    const metrics = await getUsageMetrics();

    expect(metrics).toEqual({
      totalUsers: 0,
      activeUsers7d: 0,
      totalRecords: 0,
      recordsLast24h: 0,
    });
  });
});
