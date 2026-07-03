/**
 * SyncStatusBanner 单元测试
 *
 * regression: fix-cold-resume-silent-loss (Phase 7 §5.2)
 * regression: fix-gateway-url-mismatch（扩展 unreachable 状态）
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, fireEvent } from "@testing-library/react";
import React from "react";

// 在 import 组件前 mock gateway-client
// 允许测试控制 ws status + 订阅回调
type StatusCb = (s: "connecting" | "open" | "closed") => void;

const mockClient = {
  _status: "closed" as "connecting" | "open" | "closed",
  _subs: new Set<StatusCb>(),
  getStatus() {
    return this._status;
  },
  onStatusChange(cb: StatusCb) {
    this._subs.add(cb);
    return () => {
      this._subs.delete(cb);
    };
  },
  /** 测试辅助：模拟 ws 状态变化 */
  __emit(s: "connecting" | "open" | "closed") {
    this._status = s;
    for (const cb of this._subs) cb(s);
  },
  /** 重置 */
  __reset() {
    this._status = "closed";
    this._subs.clear();
  },
};

vi.mock("@/features/chat/lib/gateway-client", () => ({
  getGatewayClient: () => mockClient,
}));

import { SyncStatusBanner } from "./sync-status-banner";

describe("SyncStatusBanner [regression: fix-cold-resume-silent-loss]", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockClient.__reset();
    // 默认 online
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setOnline(v: boolean) {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => v,
    });
  }

  it("should_hide_banner_during_first_15s_grace_period", () => {
    // 初始 ws=closed 但在 grace 期内 → 不显示
    mockClient._status = "closed";
    const { queryByTestId } = render(<SyncStatusBanner />);

    // 刚 mount，time=0
    expect(queryByTestId("sync-status-banner")).toBeNull();

    // 推进到 10s（仍在 grace 内）
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(queryByTestId("sync-status-banner")).toBeNull();
  });

  it("should_show_offline_banner_when_navigator_offline", () => {
    setOnline(false);
    mockClient._status = "closed";
    const { queryByTestId } = render(<SyncStatusBanner />);

    // offline 不受 grace 约束，立即显示
    act(() => {
      // trigger one evaluate tick
      vi.advanceTimersByTime(1_000);
    });
    const el = queryByTestId("sync-status-banner");
    expect(el).not.toBeNull();
    expect(el?.getAttribute("data-state")).toBe("offline");
    expect(el?.textContent).toContain("离线");
  });

  it("should_show_ws_unavailable_banner_when_ws_not_open_for_30s_after_grace", () => {
    setOnline(true);
    mockClient._status = "closed";
    const { queryByTestId } = render(<SyncStatusBanner />);

    // 15s grace + 30s threshold = 45s 必然已过
    act(() => {
      vi.advanceTimersByTime(46_000);
    });

    const el = queryByTestId("sync-status-banner");
    expect(el).not.toBeNull();
    expect(el?.getAttribute("data-state")).toBe("ws-unavailable");
    expect(el?.textContent).toContain("同步暂不可用");
  });

  it("should_hide_banner_when_ws_becomes_open", () => {
    setOnline(true);
    mockClient._status = "closed";
    const { queryByTestId } = render(<SyncStatusBanner />);

    // 跨过 grace + 30s 阈值 → ws-unavailable
    act(() => {
      vi.advanceTimersByTime(46_000);
    });
    expect(queryByTestId("sync-status-banner")).not.toBeNull();

    // ws 变为 open → banner 消失
    act(() => {
      mockClient.__emit("open");
    });
    expect(queryByTestId("sync-status-banner")).toBeNull();
  });

  it("should_reset_grace_timer_on_visibility_resume", () => {
    setOnline(true);
    mockClient._status = "closed";
    const { queryByTestId } = render(<SyncStatusBanner />);

    // 先进入 ws-unavailable
    act(() => {
      vi.advanceTimersByTime(46_000);
    });
    expect(queryByTestId("sync-status-banner")?.getAttribute("data-state")).toBe(
      "ws-unavailable",
    );

    // 触发 visibilitychange → visible（模拟 App resume）
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    // 重置 grace 后，10s 内不显示任何条
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(queryByTestId("sync-status-banner")).toBeNull();
  });

  it("should_never_show_banner_when_both_online_and_ws_open", () => {
    setOnline(true);
    mockClient._status = "open";
    const { queryByTestId } = render(<SyncStatusBanner />);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(queryByTestId("sync-status-banner")).toBeNull();
  });

  it("should_show_offline_immediately_even_within_grace_period", () => {
    // offline 信号不应被 grace 屏蔽（数据本地安全，用户需要立刻知道离线）
    setOnline(false);
    mockClient._status = "closed";
    const { queryByTestId } = render(<SyncStatusBanner />);

    act(() => {
      vi.advanceTimersByTime(500); // 仍在 grace 内
    });

    const el = queryByTestId("sync-status-banner");
    expect(el).not.toBeNull();
    expect(el?.getAttribute("data-state")).toBe("offline");
  });

  it("should_transition_offline_to_hidden_when_back_online_and_ws_open", () => {
    setOnline(false);
    mockClient._status = "open";
    const { queryByTestId } = render(<SyncStatusBanner />);

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(queryByTestId("sync-status-banner")?.getAttribute("data-state")).toBe(
      "offline",
    );

    // 恢复在线
    setOnline(true);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(queryByTestId("sync-status-banner")).toBeNull();
  });
});

// ────────────────────────────────────────────────────────────────────
// fix-gateway-url-mismatch：HTTP 通道不可达告警
// ────────────────────────────────────────────────────────────────────

describe("SyncStatusBanner gateway unreachable [regression: fix-gateway-url-mismatch]", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    mockClient.__reset();
    // 默认 ws=open + online，保证 fix-cold-resume-silent-loss 的 banner 不会显示
    mockClient._status = "open";
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => true,
    });
    const health = await import("@/shared/lib/gateway-health");
    health.__resetGatewayHealthForTest();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("should_render_unreachable_banner_when_gateway_health_is_unreachable", async () => {
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayUnreachable("http://gw.test", "test reason");

    const { queryByTestId } = render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });

    const banner = queryByTestId("gateway-unreachable-banner");
    expect(banner).not.toBeNull();
    // 主文案
    expect(banner?.textContent).toContain("同步通道异常");
    // 副文案
    expect(banner?.textContent).toContain(
      "服务器地址或网络异常，点击重试或前往设置检查",
    );
  });

  it("should_NOT_render_unreachable_banner_when_gateway_health_is_ok", async () => {
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayHealthy();

    const { queryByTestId } = render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect(queryByTestId("gateway-unreachable-banner")).toBeNull();
  });

  it("should_NOT_render_unreachable_banner_when_gateway_health_is_unknown", async () => {
    const health = await import("@/shared/lib/gateway-health");
    health.__resetGatewayHealthForTest();
    // status=unknown：初始状态，探针未跑

    const { queryByTestId } = render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect(queryByTestId("gateway-unreachable-banner")).toBeNull();
  });

  it("should_auto_hide_unreachable_banner_when_health_recovers_to_ok", async () => {
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayUnreachable("http://gw.test", "preset");

    const { queryByTestId } = render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(queryByTestId("gateway-unreachable-banner")).not.toBeNull();

    // 模拟 sync-orchestrator 推送成功调用 markHealthy
    act(() => {
      health.markGatewayHealthy();
    });

    expect(queryByTestId("gateway-unreachable-banner")).toBeNull();
  });

  it("should_show_retry_button_inside_unreachable_banner", async () => {
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayUnreachable("http://gw.test", "preset");

    const { queryByTestId, getByRole } = render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(queryByTestId("gateway-unreachable-banner")).not.toBeNull();

    const retryBtn = getByRole("button", { name: /重试/ });
    expect(retryBtn).toBeTruthy();
    expect(retryBtn.textContent).toBe("重试");
  });

  it("should_show_checking_label_when_retry_button_clicked", async () => {
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayUnreachable("http://gw.test", "preset");

    // 让探针保持 pending，按钮应一直显示"检查中"
    let releaseFetch!: (r: Response) => void;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        () =>
          new Promise<Response>((r) => {
            releaseFetch = r;
          }),
      );

    const { getByRole } = render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });

    const retryBtn = getByRole("button", { name: /重试/ });
    act(() => {
      fireEvent.click(retryBtn);
    });

    // 探针进行中 → 按钮变"检查中"
    expect(retryBtn.textContent).toMatch(/检查中/);
    // disabled 防止重复点
    expect((retryBtn as HTMLButtonElement).disabled).toBe(true);

    // 解除 pending
    await act(async () => {
      releaseFetch(new Response("ok", { status: 200 }));
      await Promise.resolve();
      await Promise.resolve();
    });
    fetchSpy.mockRestore();
  });

  it("should_hide_banner_when_retry_probe_returns_ok", async () => {
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayUnreachable("http://gw.test", "preset");

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));

    const { getByRole, queryByTestId } = render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });

    const retryBtn = getByRole("button", { name: /重试/ });
    await act(async () => {
      fireEvent.click(retryBtn);
      // 让 microtask + macrotask 跑完
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(10);
      await Promise.resolve();
    });

    // 探针返回 200 → 健康状态切到 ok → banner 消失
    expect(queryByTestId("gateway-unreachable-banner")).toBeNull();
    fetchSpy.mockRestore();
  });

  it("should_keep_banner_when_retry_probe_still_fails", async () => {
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayUnreachable("http://gw.test", "preset");

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("oops", { status: 500 }));

    const { getByRole, queryByTestId } = render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });

    const retryBtn = getByRole("button", { name: /重试/ });
    await act(async () => {
      fireEvent.click(retryBtn);
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(10);
      await Promise.resolve();
    });

    // 仍然 unreachable → banner 保留
    expect(queryByTestId("gateway-unreachable-banner")).not.toBeNull();
    // 按钮回到"重试"
    expect(retryBtn.textContent).toBe("重试");
    fetchSpy.mockRestore();
  });

  it("should_NOT_expose_httpBase_or_reason_in_banner_ui", async () => {
    // spec 接口约定：不在 banner 上展示完整 httpBase 与 reason
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayUnreachable(
      "http://internal-host.example.com:9999",
      "服务端错误 500",
    );

    const { queryByTestId } = render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });

    const banner = queryByTestId("gateway-unreachable-banner");
    expect(banner).not.toBeNull();
    expect(banner?.textContent ?? "").not.toContain("internal-host.example.com");
    expect(banner?.textContent ?? "").not.toContain("9999");
    expect(banner?.textContent ?? "").not.toContain("服务端错误 500");
  });
});

// ────────────────────────────────────────────────────────────────────
// fix-gateway-url-mismatch 场景 1.6：banner 与顶栏各占独立空间
// 结构契约（jsdom 无布局引擎，遮挡验收归 E2E）：
//   - banner 渲染时把实际高度写入根节点 --sync-banner-height，隐藏时归零
//   - 同一时刻至多渲染一条 banner（单条 invariant）
//   - 三态（unreachable / offline / ws-unavailable）统一走该高度变量模型
// ────────────────────────────────────────────────────────────────────

describe("SyncStatusBanner layout height variable [regression: fix-gateway-url-mismatch]", () => {
  let offsetHeightSpy: ReturnType<typeof vi.spyOn> | null = null;

  beforeEach(async () => {
    vi.useFakeTimers();
    mockClient.__reset();
    mockClient._status = "open";
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => true,
    });
    const health = await import("@/shared/lib/gateway-health");
    health.__resetGatewayHealthForTest();
    // jsdom offsetHeight 默认 0；mock 为固定值以便区分"渲染"与"归零"
    offsetHeightSpy = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(48);
    document.documentElement.style.removeProperty("--sync-banner-height");
  });

  afterEach(() => {
    offsetHeightSpy?.mockRestore();
    offsetHeightSpy = null;
    document.documentElement.style.removeProperty("--sync-banner-height");
    vi.useRealTimers();
  });

  function bannerHeightVar(): string {
    return document.documentElement.style.getPropertyValue(
      "--sync-banner-height",
    );
  }

  it("should_write_banner_height_to_css_variable_when_unreachable_visible", async () => {
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayUnreachable("http://gw.test", "preset");

    render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect(bannerHeightVar()).toBe("48px");
  });

  it("should_reset_css_variable_to_zero_when_no_banner_visible", async () => {
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayHealthy(); // ok + ws open + online → 无 banner

    render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });

    expect(bannerHeightVar()).toBe("0px");
  });

  it("should_write_css_variable_for_offline_banner_too", async () => {
    // 三态统一：offline banner 同样写入高度变量
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => false,
    });

    render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });

    expect(bannerHeightVar()).toBe("48px");
  });

  it("should_reset_css_variable_to_zero_on_unmount", async () => {
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayUnreachable("http://gw.test", "preset");

    const { unmount } = render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(bannerHeightVar()).toBe("48px");

    act(() => {
      unmount();
    });
    expect(bannerHeightVar()).toBe("0px");
  });

  it("should_render_at_most_one_banner_when_multiple_conditions_true", async () => {
    // 同时满足 unreachable + offline + ws 不 open：单条 invariant，只渲染最高优先级
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => false,
    });
    mockClient._status = "closed";
    const health = await import("@/shared/lib/gateway-health");
    health.markGatewayUnreachable("http://gw.test", "preset");

    const { container, queryByTestId } = render(<SyncStatusBanner />);
    act(() => {
      vi.advanceTimersByTime(46_000);
    });

    const banners = container.querySelectorAll(
      '[data-testid="gateway-unreachable-banner"],[data-testid="sync-status-banner"]',
    );
    expect(banners.length).toBe(1);
    // 最高优先级是 unreachable
    expect(queryByTestId("gateway-unreachable-banner")).not.toBeNull();
    expect(queryByTestId("sync-status-banner")).toBeNull();
  });
});
