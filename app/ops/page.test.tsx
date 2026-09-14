/**
 * 运营仪表盘页面 — 单元测试
 * spec: ops-dashboard.md 场景 1.1/1.2/2.1/3.1/4.1/4.2/5.1/5.2/5.3
 *
 * mock auth 与 ops API 层，验证纯渲染与权限/异常分支。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// ── Mock 依赖 ──

const initAuthMock = vi.fn(() => Promise.resolve());
const isLoggedInMock = vi.fn(() => true);
vi.mock("@/shared/lib/auth", () => ({
  initAuth: () => initAuthMock(),
  isLoggedIn: () => isLoggedInMock(),
}));

const fetchOpsOverviewMock = vi.fn();
vi.mock("@/shared/lib/api/ops", () => ({
  fetchOpsOverview: () => fetchOpsOverviewMock(),
}));

import OpsPage from "./page";

function makeOverview(): any {
  return {
    feedback: {
      byStatus: {
        received: 2,
        duplicate: 1,
        fixing: 3,
        fixed_pending_release: 4,
        awaiting_confirm: 5,
        closed: 6,
        reopened: 0,
      },
      totals: { total: 21, inApp: 15, sentry: 6, linkedIssue: 8 },
      recent: [
        {
          id: "fb-1",
          title: "[voice] 录音完成后不显示",
          description: "录音完成后时间线不显示记录",
          source: "in-app",
          severity: "P1",
          status: "fixing",
          githubIssue: 123,
          createdAt: "2026-09-13T01:00:00.000Z",
        },
        {
          id: "fb-2",
          title: null,
          description: "TypeError: Cannot read properties of undefined",
          source: "sentry",
          severity: null,
          status: "received",
          githubIssue: null,
          createdAt: "2026-09-12T08:30:00.000Z",
        },
      ],
    },
    releases: [
      {
        id: "rel-1",
        version: "1.4.0",
        versionCode: 140,
        platform: "android",
        releaseType: "ota",
        isActive: true,
        createdAt: "2026-09-10T02:00:00.000Z",
      },
    ],
    metrics: {
      totalUsers: 42,
      activeUsers7d: 17,
      totalRecords: 1337,
      recordsLast24h: 56,
    },
  };
}

function makeEmptyOverview(): any {
  return {
    feedback: {
      byStatus: {
        received: 0,
        duplicate: 0,
        fixing: 0,
        fixed_pending_release: 0,
        awaiting_confirm: 0,
        closed: 0,
        reopened: 0,
      },
      totals: { total: 0, inApp: 0, sentry: 0, linkedIssue: 0 },
      recent: [],
    },
    releases: [],
    metrics: { totalUsers: 0, activeUsers7d: 0, totalRecords: 0, recordsLast24h: 0 },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  initAuthMock.mockResolvedValue(undefined);
  isLoggedInMock.mockReturnValue(true);
  fetchOpsOverviewMock.mockReset();
});

// ── 权限控制（场景 4.1/4.2/5.3） ──

describe("OpsPage 权限控制", () => {
  // 场景 4.1：未登录 → 无权限提示，不打接口、不显示数据
  it("should_show_forbidden_and_skip_fetch_when_not_logged_in", async () => {
    isLoggedInMock.mockReturnValue(false);

    render(<OpsPage />);

    await waitFor(() => {
      expect(screen.getByText("无权限")).toBeTruthy();
    });
    expect(fetchOpsOverviewMock).not.toHaveBeenCalled();
    expect(screen.queryByText("反馈漏斗")).toBeNull();
  });

  // 场景 4.2：非管理员（403）→ 无权限提示
  it("should_show_forbidden_when_api_returns_403", async () => {
    const err = Object.assign(new Error("Forbidden"), { status: 403 });
    fetchOpsOverviewMock.mockRejectedValue(err);

    render(<OpsPage />);

    await waitFor(() => {
      expect(screen.getByText("无权限")).toBeTruthy();
    });
    expect(screen.queryByText("反馈漏斗")).toBeNull();
  });

  // 场景 5.3：ADMIN_USER_ID 未配置（503）→ 无权限提示
  it("should_show_forbidden_when_api_returns_503", async () => {
    const err = Object.assign(new Error("管理功能未配置"), { status: 503 });
    fetchOpsOverviewMock.mockRejectedValue(err);

    render(<OpsPage />);

    await waitFor(() => {
      expect(screen.getByText("无权限")).toBeTruthy();
    });
  });
});

// ── 异常与边界（场景 5.1/5.2） ──

describe("OpsPage 异常与边界", () => {
  // 场景 5.2：接口失败 → 错误提示 + 重试入口，不渲染半成品数据
  it("should_show_error_with_retry_when_request_fails", async () => {
    fetchOpsOverviewMock.mockRejectedValue(new Error("网络异常"));

    render(<OpsPage />);

    await waitFor(() => {
      expect(screen.getByText("加载失败")).toBeTruthy();
    });
    expect(screen.getByText("网络异常")).toBeTruthy();
    expect(screen.queryByText("反馈漏斗")).toBeNull();

    // 点击重试 → 重新拉取并成功渲染
    fetchOpsOverviewMock.mockResolvedValue(makeOverview());
    fireEvent.click(screen.getByText("重试"));

    await waitFor(() => {
      expect(screen.getByText("反馈漏斗")).toBeTruthy();
    });
    expect(fetchOpsOverviewMock).toHaveBeenCalledTimes(2);
  });

  // 场景 5.1：空数据 → 漏斗显示 0、空状态文案、不崩溃
  it("should_show_empty_states_when_no_data", async () => {
    fetchOpsOverviewMock.mockResolvedValue(makeEmptyOverview());

    render(<OpsPage />);

    await waitFor(() => {
      expect(screen.getByText("暂无反馈")).toBeTruthy();
    });
    expect(screen.getByText("暂无发版记录")).toBeTruthy();
    // 漏斗卡片全为 0（7 个状态卡片 + 4 个指标卡片均渲染数字 0）
    expect(screen.getAllByText("0").length).toBeGreaterThanOrEqual(7);
    expect(screen.getByText(/反馈总量 0/)).toBeTruthy();
  });
});

// ── 正常渲染（场景 1.1/1.2/2.1/3.1） ──

describe("OpsPage 仪表盘渲染", () => {
  it("should_render_funnel_metrics_feedback_and_releases_when_loaded", async () => {
    fetchOpsOverviewMock.mockResolvedValue(makeOverview());

    render(<OpsPage />);

    // 场景 1.1：漏斗卡片 + 总量行
    await waitFor(() => {
      expect(screen.getByText("反馈漏斗")).toBeTruthy();
    });
    // 状态文案同时出现在漏斗卡片与反馈条目状态列，允许出现多次
    expect(screen.getAllByText("已收到").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("修复中").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("已修复待发版")).toBeTruthy();
    expect(screen.getByText("待用户确认")).toBeTruthy();
    expect(screen.getByText("已关闭")).toBeTruthy();
    expect(screen.getByText("重复")).toBeTruthy();
    expect(screen.getByText("重开")).toBeTruthy();
    expect(screen.getByText(/反馈总量 21/)).toBeTruthy();
    expect(screen.getByText(/应用内 15/)).toBeTruthy();
    expect(screen.getByText(/Sentry 6/)).toBeTruthy();
    expect(screen.getByText(/已关联 Issue 8/)).toBeTruthy();

    // 场景 3.1：核心指标
    expect(screen.getByText("用户总数")).toBeTruthy();
    expect(screen.getByText("42")).toBeTruthy();
    expect(screen.getByText("7 日活跃用户")).toBeTruthy();
    expect(screen.getByText("记录总数")).toBeTruthy();
    expect(screen.getByText("1337")).toBeTruthy();
    expect(screen.getByText("24 小时新增记录")).toBeTruthy();
    expect(screen.getByText("56")).toBeTruthy();

    // 场景 1.2：最近反馈 — 有标题显示标题，关联 issue 显示编号
    expect(screen.getByText("[voice] 录音完成后不显示")).toBeTruthy();
    expect(screen.getByText("#123")).toBeTruthy();
    // 无标题 → 显示描述摘要；severity 为 null → 占位符
    expect(
      screen.getByText("TypeError: Cannot read properties of undefined"),
    ).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();

    // 场景 2.1：最近发版
    expect(screen.getByText("v1.4.0")).toBeTruthy();
    expect(screen.getByText("ota")).toBeTruthy();
    expect(screen.getByText("android")).toBeTruthy();
    expect(screen.getByText("已启用")).toBeTruthy();
  });

  it("should_refetch_when_refresh_button_clicked", async () => {
    fetchOpsOverviewMock.mockResolvedValue(makeOverview());

    render(<OpsPage />);

    await waitFor(() => {
      expect(screen.getByText("反馈漏斗")).toBeTruthy();
    });
    fireEvent.click(screen.getByText("刷新"));

    await waitFor(() => {
      expect(fetchOpsOverviewMock).toHaveBeenCalledTimes(2);
    });
  });
});
