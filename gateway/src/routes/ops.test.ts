/**
 * 运营仪表盘概览路由 — 单元测试
 * spec: ops-dashboard.md 场景 1.1/1.2/2.1/3.1/4.1/4.2/4.3/5.1/5.3 + 接口约定
 *
 * 权限分层：内部 token（checkInternalToken）或管理员 JWT（userId === ADMIN_USER_ID），
 * 任一通过即放行；都无凭证 → 401；非管理员 → 403；ADMIN_USER_ID 未配置且非内部 token → 503。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Mock 依赖 ──

vi.mock("../lib/http-helpers.js", () => ({
  sendJson: vi.fn(),
  sendError: vi.fn(),
}));

vi.mock("../auth/jwt.js", () => ({
  verifyAccessToken: vi.fn(),
}));

vi.mock("../handlers/feedback-loop.js", () => ({
  checkInternalToken: vi.fn(),
}));

vi.mock("../db/repositories/ops.js", () => ({
  getFeedbackOverview: vi.fn(),
  listRecentReleases: vi.fn(),
  getUsageMetrics: vi.fn(),
}));

vi.mock("../jobs/sweep-stale-records.js", () => ({
  sweepStaleRecords: vi.fn(),
}));

vi.mock("../lib/sentry.js", () => ({
  captureException: vi.fn(),
}));

import { sendJson, sendError } from "../lib/http-helpers.js";
import { verifyAccessToken } from "../auth/jwt.js";
import { checkInternalToken } from "../handlers/feedback-loop.js";
import {
  getFeedbackOverview,
  listRecentReleases,
  getUsageMetrics,
} from "../db/repositories/ops.js";
import { sweepStaleRecords } from "../jobs/sweep-stale-records.js";
import { registerOpsRoutes } from "./ops.js";

// ── 捕获注册的 handler ──

type Handler = (req: any, res: any, params: any, query: any) => Promise<void>;
const handlers = new Map<string, Handler>();

const fakeRouter = {
  get: vi.fn((path: string, h: Handler) => handlers.set(`GET ${path}`, h)),
  post: vi.fn((path: string, h: Handler) => handlers.set(`POST ${path}`, h)),
  patch: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
};

const ADMIN_ID = "admin-user-1";
const SAVED_ADMIN = process.env.ADMIN_USER_ID;

function makeFeedbackOverview() {
  return {
    byStatus: {
      received: 2,
      duplicate: 1,
      fixing: 0,
      fixed_pending_release: 3,
      awaiting_confirm: 1,
      closed: 5,
      reopened: 0,
    },
    totals: { total: 12, inApp: 9, sentry: 3, linkedIssue: 4 },
    recent: [
      {
        id: "fb-1",
        title: "[voice] 录音完成后不显示",
        description: "录音完成后时间线不显示记录",
        source: "in-app",
        severity: "P1",
        status: "fixing",
        github_issue: 123,
        created_at: "2026-09-13T01:00:00.000Z",
      },
      {
        id: "fb-2",
        title: null,
        description: "TypeError: Cannot read properties of undefined",
        source: "sentry",
        severity: "P0",
        status: "received",
        github_issue: null,
        created_at: "2026-09-12T08:30:00.000Z",
      },
    ],
  };
}

function makeReleases() {
  return [
    {
      id: "rel-1",
      version: "1.4.0",
      version_code: 140,
      platform: "android",
      release_type: "ota",
      bundle_url: "/api/v1/releases/bundles/bundle-v1.4.0.zip",
      file_size: 1024,
      checksum: "abc",
      changelog: null,
      is_mandatory: false,
      is_active: true,
      min_native_version: null,
      published_by: ADMIN_ID,
      created_at: "2026-09-10T02:00:00.000Z",
    },
  ];
}

function makeMetrics() {
  return { totalUsers: 42, activeUsers7d: 17, totalRecords: 1337, recordsLast24h: 56 };
}

function setupHappyPath() {
  vi.mocked(checkInternalToken).mockReturnValue(false);
  vi.mocked(verifyAccessToken).mockReturnValue({ userId: ADMIN_ID });
  vi.mocked(getFeedbackOverview).mockResolvedValue(makeFeedbackOverview() as any);
  vi.mocked(listRecentReleases).mockResolvedValue(makeReleases() as any);
  vi.mocked(getUsageMetrics).mockResolvedValue(makeMetrics());
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of [
    checkInternalToken, verifyAccessToken,
    getFeedbackOverview, listRecentReleases, getUsageMetrics,
    sweepStaleRecords,
  ]) {
    (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  handlers.clear();
  registerOpsRoutes(fakeRouter as any);
  process.env.ADMIN_USER_ID = ADMIN_ID;
});

afterEach(() => {
  if (SAVED_ADMIN === undefined) delete process.env.ADMIN_USER_ID;
  else process.env.ADMIN_USER_ID = SAVED_ADMIN;
});

const adminReq = { headers: { authorization: "Bearer admin-jwt" } } as any;

// ── GET /api/v1/ops/overview — 权限分层（场景 4.1/4.2/4.3/5.3） ──

describe("GET /api/v1/ops/overview 权限分层", () => {
  // 场景 4.1 / 行为 2-1：无凭证 → 401
  it("should_return_401_when_no_credentials", async () => {
    vi.mocked(checkInternalToken).mockReturnValue(false);

    await handlers.get("GET /api/v1/ops/overview")!({ headers: {} } as any, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 401);
    expect(sendJson).not.toHaveBeenCalled();
    expect(getFeedbackOverview).not.toHaveBeenCalled();
  });

  it("should_return_401_when_jwt_invalid", async () => {
    vi.mocked(checkInternalToken).mockReturnValue(false);
    vi.mocked(verifyAccessToken).mockImplementation(() => { throw new Error("bad token"); });

    await handlers.get("GET /api/v1/ops/overview")!(adminReq, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 401);
    expect(sendJson).not.toHaveBeenCalled();
  });

  // 场景 4.2 / 行为 2-2：普通用户 JWT → 403
  it("should_return_403_when_user_is_not_admin", async () => {
    vi.mocked(checkInternalToken).mockReturnValue(false);
    vi.mocked(verifyAccessToken).mockReturnValue({ userId: "normal-user" });

    await handlers.get("GET /api/v1/ops/overview")!(adminReq, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 403);
    expect(sendJson).not.toHaveBeenCalled();
    expect(getFeedbackOverview).not.toHaveBeenCalled();
  });

  // 场景 5.3：ADMIN_USER_ID 未配置 + 仅用户 JWT → 503（而非静默放行）
  it("should_return_503_when_admin_user_id_not_configured", async () => {
    delete process.env.ADMIN_USER_ID;
    vi.mocked(checkInternalToken).mockReturnValue(false);
    vi.mocked(verifyAccessToken).mockReturnValue({ userId: "normal-user" });

    await handlers.get("GET /api/v1/ops/overview")!(adminReq, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 503);
    expect(sendJson).not.toHaveBeenCalled();
  });

  // 接口约定顺序：「未配置管理员」只影响已认证用户；
  // 无凭证请求即使 ADMIN_USER_ID 未配置也必须 401（不得变成 503）
  it("should_return_401_when_no_credentials_even_if_admin_unconfigured", async () => {
    delete process.env.ADMIN_USER_ID;
    vi.mocked(checkInternalToken).mockReturnValue(false);

    await handlers.get("GET /api/v1/ops/overview")!({ headers: {} } as any, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 401);
    expect(sendJson).not.toHaveBeenCalled();
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  // 场景 4.3 / 行为 2-3：内部 token → 放行（即使 ADMIN_USER_ID 未配置）
  it("should_return_overview_when_internal_token_valid", async () => {
    delete process.env.ADMIN_USER_ID;
    vi.mocked(checkInternalToken).mockReturnValue(true);
    vi.mocked(getFeedbackOverview).mockResolvedValue(makeFeedbackOverview() as any);
    vi.mocked(listRecentReleases).mockResolvedValue(makeReleases() as any);
    vi.mocked(getUsageMetrics).mockResolvedValue(makeMetrics());

    await handlers.get("GET /api/v1/ops/overview")!(
      { headers: { authorization: "Bearer e2e-internal-token" } } as any, {} as any, {}, {},
    );

    expect(sendError).not.toHaveBeenCalled();
    expect(sendJson).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      feedback: expect.any(Object),
      releases: expect.any(Array),
      metrics: expect.any(Object),
    }));
    // 内部 token 路径不应触达 JWT 校验
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });
});

// ── 聚合输出形状（场景 1.1/1.2/2.1/3.1 + 接口约定） ──

describe("GET /api/v1/ops/overview 聚合输出", () => {
  it("should_return_camelCase_overview_when_admin_jwt", async () => {
    setupHappyPath();

    await handlers.get("GET /api/v1/ops/overview")!(adminReq, {} as any, {}, {});

    expect(sendJson).toHaveBeenCalledTimes(1);
    const body = vi.mocked(sendJson).mock.calls[0][1];

    // 场景 1.1：漏斗分布 + 总量
    expect(body.feedback.byStatus).toEqual({
      received: 2,
      duplicate: 1,
      fixing: 0,
      fixed_pending_release: 3,
      awaiting_confirm: 1,
      closed: 5,
      reopened: 0,
    });
    expect(body.feedback.totals).toEqual({ total: 12, inApp: 9, sentry: 3, linkedIssue: 4 });

    // 场景 1.2：最近反馈 camelCase + 时间 ISO Z 原样透传
    expect(body.feedback.recent[0]).toEqual({
      id: "fb-1",
      title: "[voice] 录音完成后不显示",
      description: "录音完成后时间线不显示记录",
      source: "in-app",
      severity: "P1",
      status: "fixing",
      githubIssue: 123,
      createdAt: "2026-09-13T01:00:00.000Z",
    });
    // sentry 来源：title/githubIssue 为 null 也完整输出
    expect(body.feedback.recent[1].title).toBeNull();
    expect(body.feedback.recent[1].githubIssue).toBeNull();
    expect(body.feedback.recent[1].source).toBe("sentry");

    // 场景 2.1：发版 camelCase
    expect(body.releases[0]).toEqual({
      id: "rel-1",
      version: "1.4.0",
      versionCode: 140,
      platform: "android",
      releaseType: "ota",
      isActive: true,
      createdAt: "2026-09-10T02:00:00.000Z",
    });

    // 场景 3.1：核心指标
    expect(body.metrics).toEqual({
      totalUsers: 42,
      activeUsers7d: 17,
      totalRecords: 1337,
      recordsLast24h: 56,
    });
  });

  // 场景 5.1：空数据 → 全零 + 空数组，不报错
  it("should_return_zeroed_overview_when_no_data", async () => {
    vi.mocked(checkInternalToken).mockReturnValue(false);
    vi.mocked(verifyAccessToken).mockReturnValue({ userId: ADMIN_ID });
    vi.mocked(getFeedbackOverview).mockResolvedValue({
      byStatus: {
        received: 0, duplicate: 0, fixing: 0, fixed_pending_release: 0,
        awaiting_confirm: 0, closed: 0, reopened: 0,
      },
      totals: { total: 0, inApp: 0, sentry: 0, linkedIssue: 0 },
      recent: [],
    } as any);
    vi.mocked(listRecentReleases).mockResolvedValue([]);
    vi.mocked(getUsageMetrics).mockResolvedValue({
      totalUsers: 0, activeUsers7d: 0, totalRecords: 0, recordsLast24h: 0,
    });

    await handlers.get("GET /api/v1/ops/overview")!(adminReq, {} as any, {}, {});

    const body = vi.mocked(sendJson).mock.calls[0][1];
    expect(body.feedback.recent).toEqual([]);
    expect(body.feedback.totals.total).toBe(0);
    expect(Object.values(body.feedback.byStatus)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(body.releases).toEqual([]);
    expect(body.metrics.totalUsers).toBe(0);
  });

  // 场景 5.2 服务端侧：聚合查询失败 → 500，不返回半成品数据
  it("should_return_500_when_aggregation_query_fails", async () => {
    vi.mocked(checkInternalToken).mockReturnValue(false);
    vi.mocked(verifyAccessToken).mockReturnValue({ userId: ADMIN_ID });
    vi.mocked(getFeedbackOverview).mockRejectedValue(new Error("db down"));
    vi.mocked(listRecentReleases).mockResolvedValue(makeReleases() as any);
    vi.mocked(getUsageMetrics).mockResolvedValue(makeMetrics());

    await handlers.get("GET /api/v1/ops/overview")!(adminReq, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 500);
    expect(sendJson).not.toHaveBeenCalled();
  });
});

// ── POST /api/v1/ops/sweep-stale — fix-processing-stuck 场景 3.1/3.2 ──

describe("POST /api/v1/ops/sweep-stale [regression: fix-processing-stuck]", () => {
  // 场景 3.2：无凭证 → 401
  it("should_return_401_when_no_credentials", async () => {
    vi.mocked(checkInternalToken).mockReturnValue(false);

    await handlers.get("POST /api/v1/ops/sweep-stale")!({ headers: {} } as any, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 401);
    expect(sendJson).not.toHaveBeenCalled();
    expect(sweepStaleRecords).not.toHaveBeenCalled();
  });

  // 权限分层：普通用户 JWT → 403
  it("should_return_403_when_user_is_not_admin", async () => {
    vi.mocked(checkInternalToken).mockReturnValue(false);
    vi.mocked(verifyAccessToken).mockReturnValue({ userId: "normal-user" });

    await handlers.get("POST /api/v1/ops/sweep-stale")!(adminReq, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 403);
    expect(sendJson).not.toHaveBeenCalled();
    expect(sweepStaleRecords).not.toHaveBeenCalled();
  });

  // 场景 3.1：internal token → 立即执行清扫并返回 swept 数量
  it("should_sweep_and_return_swept_count_when_internal_token_valid", async () => {
    vi.mocked(checkInternalToken).mockReturnValue(true);
    vi.mocked(sweepStaleRecords).mockResolvedValue({ swept: 3 });

    await handlers.get("POST /api/v1/ops/sweep-stale")!(
      { headers: { authorization: "Bearer e2e-internal-token" } } as any, {} as any, {}, {},
    );

    expect(sweepStaleRecords).toHaveBeenCalledTimes(1);
    expect(sendError).not.toHaveBeenCalled();
    expect(sendJson).toHaveBeenCalledWith(expect.anything(), { swept: 3 });
    // 内部 token 路径不应触达 JWT 校验
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  // 边界：清扫执行失败 → 500，不返回半成品数据
  it("should_return_500_when_sweep_fails", async () => {
    vi.mocked(checkInternalToken).mockReturnValue(true);
    vi.mocked(sweepStaleRecords).mockRejectedValue(new Error("db down"));

    await handlers.get("POST /api/v1/ops/sweep-stale")!(
      { headers: { authorization: "Bearer e2e-internal-token" } } as any, {} as any, {}, {},
    );

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 500);
    expect(sendJson).not.toHaveBeenCalled();
  });
});
