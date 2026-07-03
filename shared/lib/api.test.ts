/**
 * auth-session spec 场景 3 & 4: token 自动刷新 + refresh 失败跳登录
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock auth module
const mockGetAccessToken = vi.fn().mockReturnValue("valid_token");
const mockGetRefreshTokenValue = vi.fn().mockReturnValue("rt_123");
const mockUpdateTokens = vi.fn().mockResolvedValue(undefined);
const mockLogout = vi.fn().mockResolvedValue(undefined);

vi.mock("./auth", () => ({
  getAccessToken: () => mockGetAccessToken(),
  getRefreshTokenValue: () => mockGetRefreshTokenValue(),
  updateTokens: (...args: any[]) => mockUpdateTokens(...args),
  logout: () => mockLogout(),
}));

const mockRefreshToken = vi.fn();
vi.mock("./api/auth", () => ({
  refreshToken: (...args: any[]) => mockRefreshToken(...args),
}));

vi.mock("./gateway-url", () => ({
  getGatewayHttpUrl: () => "http://localhost:3001",
}));

// fix-gateway-url-mismatch 场景 1.7：mock 健康信号钩子，断言失/愈判定
const mockMarkHealthy = vi.fn();
const mockMarkUnreachable = vi.fn();
vi.mock("./gateway-health", () => ({
  markGatewayHealthy: () => mockMarkHealthy(),
  markGatewayUnreachable: (...args: any[]) => mockMarkUnreachable(...args),
}));

// Mock fetch
const mockFetch = vi.fn();
global.fetch = mockFetch;

import { api, __resetGatewayFailureCountForTest } from "./api";

/** 构造一个带 JSON content-type 的成功响应 mock */
function jsonRes(status: number, body: unknown) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
  };
}

describe("api token refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // 场景 3: access token 过期 → 自动刷新 → 重试成功
  it("should_auto_refresh_and_retry_when_401", async () => {
    // 第一次请求返回 401
    mockFetch.mockResolvedValueOnce({
      status: 401,
      ok: false,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ error: "Unauthorized" }),
    });

    // refresh 成功
    mockRefreshToken.mockResolvedValueOnce({
      accessToken: "new_at",
      refreshToken: "new_rt",
    });

    // 重试请求成功
    mockFetch.mockResolvedValueOnce({
      status: 200,
      ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ data: "success" }),
    });

    const result = await api.get("/api/v1/todos");
    expect(result).toEqual({ data: "success" });
    expect(mockRefreshToken).toHaveBeenCalledWith("rt_123");
    expect(mockUpdateTokens).toHaveBeenCalledWith("new_at", "new_rt");
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  // 场景 4: refresh token 也过期 → 清除 + 抛错
  it("should_logout_and_throw_when_refresh_fails", async () => {
    // 请求返回 401
    mockFetch.mockResolvedValueOnce({
      status: 401,
      ok: false,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ error: "Unauthorized" }),
    });

    // refresh 失败
    mockRefreshToken.mockRejectedValueOnce(new Error("Token expired"));

    await expect(api.get("/api/v1/todos")).rejects.toThrow("登录已过期，请重新登录");
    expect(mockLogout).toHaveBeenCalled();
  });

  // 边界: 不对 /auth/ 路径执行 refresh
  it("should_not_refresh_on_auth_endpoints", async () => {
    mockFetch.mockResolvedValueOnce({
      status: 401,
      ok: false,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ error: "Bad credentials" }),
    });

    await expect(api.post("/api/v1/auth/login", {})).rejects.toThrow();
    expect(mockRefreshToken).not.toHaveBeenCalled();
  });
});

// ────────────────────────────────────────────────────────────────────
// fix-gateway-url-mismatch 场景 1.7：探针误报后任意成功请求即自愈
// 失/愈判定矩阵（见 spec 接口约定 → 1.7 失/愈判定矩阵）
// ────────────────────────────────────────────────────────────────────

describe("api gateway health hooks [regression: fix-gateway-url-mismatch]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetGatewayFailureCountForTest();
    mockGetAccessToken.mockReturnValue("valid_token");
  });

  it("should_heal_when_response_is_2xx", async () => {
    mockFetch.mockResolvedValueOnce(jsonRes(200, { data: "ok" }));

    await api.get("/api/v1/todos");

    expect(mockMarkHealthy).toHaveBeenCalledTimes(1);
    expect(mockMarkUnreachable).not.toHaveBeenCalled();
  });

  it("should_heal_when_response_is_401_because_channel_is_reachable", async () => {
    // 401 → 尝试 refresh；refresh 失败 → 抛错，但通道可达仍应 heal
    mockFetch.mockResolvedValueOnce(jsonRes(401, { error: "Unauthorized" }));
    mockRefreshToken.mockRejectedValueOnce(new Error("expired"));

    await expect(api.get("/api/v1/todos")).rejects.toThrow();

    expect(mockMarkHealthy).toHaveBeenCalled();
    expect(mockMarkUnreachable).not.toHaveBeenCalled();
  });

  it("should_heal_when_response_is_business_4xx_even_though_request_throws", async () => {
    // 409 冲突：request() 因 !res.ok 抛业务错误，但收到响应 → 必须先 heal
    mockFetch.mockResolvedValueOnce(jsonRes(409, { error: "conflict" }));

    await expect(api.get("/api/v1/todos")).rejects.toThrow();

    expect(mockMarkHealthy).toHaveBeenCalledTimes(1);
    expect(mockMarkUnreachable).not.toHaveBeenCalled();
  });

  it("should_NOT_mark_unreachable_on_single_network_failure", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Failed to fetch"));

    await expect(api.get("/api/v1/todos")).rejects.toThrow();

    expect(mockMarkUnreachable).not.toHaveBeenCalled();
    expect(mockMarkHealthy).not.toHaveBeenCalled();
  });

  it("should_mark_unreachable_on_two_consecutive_network_failures", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Failed to fetch"));
    mockFetch.mockRejectedValueOnce(new Error("Failed to fetch"));

    await expect(api.get("/api/v1/todos")).rejects.toThrow();
    await expect(api.get("/api/v1/todos")).rejects.toThrow();

    // 真实签名 (httpBase, reason)
    expect(mockMarkUnreachable).toHaveBeenCalledTimes(1);
    expect(mockMarkUnreachable).toHaveBeenCalledWith(
      "http://localhost:3001",
      expect.any(String),
    );
  });

  it("should_reset_failure_count_after_heal", async () => {
    // 失败 1 次 → heal（成功）→ 失败 1 次：计数被清零，不应升级 unreachable
    mockFetch.mockRejectedValueOnce(new Error("Failed to fetch"));
    await expect(api.get("/api/v1/todos")).rejects.toThrow();

    mockFetch.mockResolvedValueOnce(jsonRes(200, { data: "ok" }));
    await api.get("/api/v1/todos");

    mockFetch.mockRejectedValueOnce(new Error("Failed to fetch"));
    await expect(api.get("/api/v1/todos")).rejects.toThrow();

    expect(mockMarkHealthy).toHaveBeenCalledTimes(1);
    expect(mockMarkUnreachable).not.toHaveBeenCalled();
  });

  it("should_count_5xx_as_failure_and_never_heal", async () => {
    // 5xx 既不 heal 也计入失败；连续 2 次 → unreachable
    mockFetch.mockResolvedValueOnce(jsonRes(500, { error: "boom" }));
    mockFetch.mockResolvedValueOnce(jsonRes(503, { error: "down" }));

    await expect(api.get("/api/v1/todos")).rejects.toThrow();
    await expect(api.get("/api/v1/todos")).rejects.toThrow();

    expect(mockMarkHealthy).not.toHaveBeenCalled();
    expect(mockMarkUnreachable).toHaveBeenCalledTimes(1);
    // reason 反映跨越阈值的那次失败（第 2 次 5xx = 503）
    expect(mockMarkUnreachable).toHaveBeenCalledWith(
      "http://localhost:3001",
      expect.stringContaining("服务端错误"),
    );
  });

  // 1.7 ↔ 2.4 正交回归：HTTP 全失败时 heal 永不触发，banner 正确保持
  it("should_never_heal_when_all_requests_fail", async () => {
    for (let i = 0; i < 4; i++) {
      mockFetch.mockRejectedValueOnce(new Error("Failed to fetch"));
    }

    for (let i = 0; i < 4; i++) {
      await expect(api.get("/api/v1/todos")).rejects.toThrow();
    }

    expect(mockMarkHealthy).not.toHaveBeenCalled();
    expect(mockMarkUnreachable).toHaveBeenCalled();
  });

  /** WebView 拦截页：HTTP-200 但 body 是 HTML（网关实际不可达） */
  function htmlRes() {
    return {
      status: 200,
      ok: true,
      headers: new Headers({ "content-type": "text/html" }),
      text: async () => "<!DOCTYPE html><html><body>intercepted</body></html>",
    };
  }

  it("should_NOT_heal_when_response_is_intercepted_html_200", async () => {
    // Phase3 审查：Capacitor WebView 拦截 localhost 返回 HTML-200，
    // 网关实际不可达 → 不得自愈
    mockFetch.mockResolvedValueOnce(htmlRes());

    await expect(api.get("/api/v1/todos")).rejects.toThrow(/无法连接 Gateway/);

    expect(mockMarkHealthy).not.toHaveBeenCalled();
  });

  it("should_count_intercepted_html_200_as_failure_toward_threshold", async () => {
    mockFetch.mockResolvedValueOnce(htmlRes());
    mockFetch.mockResolvedValueOnce(htmlRes());

    await expect(api.get("/api/v1/todos")).rejects.toThrow();
    await expect(api.get("/api/v1/todos")).rejects.toThrow();

    expect(mockMarkHealthy).not.toHaveBeenCalled();
    expect(mockMarkUnreachable).toHaveBeenCalled();
  });

  it("should_NOT_count_abort_error_as_gateway_failure", async () => {
    // 前瞻防护：主动取消请求（AbortError）不代表通道故障
    const abortErr = new Error("The user aborted a request.");
    abortErr.name = "AbortError";
    mockFetch.mockRejectedValueOnce(abortErr);
    mockFetch.mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "AbortError" }));

    await expect(api.get("/api/v1/todos")).rejects.toThrow();
    await expect(api.get("/api/v1/todos")).rejects.toThrow();

    // 两次 abort 不应累计到阈值
    expect(mockMarkUnreachable).not.toHaveBeenCalled();
  });
});
