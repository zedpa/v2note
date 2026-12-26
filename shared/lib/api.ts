/**
 * Base API client for Gateway REST API.
 * Replaces direct Supabase client calls.
 */

import { getGatewayHttpUrl } from "./gateway-url";
import {
  markGatewayHealthy,
  markGatewayUnreachable,
} from "./gateway-health";

/** @deprecated deviceId 已废弃，保留空实现供未清理的调用方编译通过 */
export function setApiDeviceId(_id: string) { /* no-op */ }
/** @deprecated */
export function getApiDeviceId(): string | null { return null; }

/** Get auth module lazily to avoid circular imports */
async function getAuth() {
  return import("./auth");
}

// ────────────────────────────────────────────────────────────────────
// fix-gateway-url-mismatch 场景 1.7：网关健康失/愈判定（双出口不变量之一）
//
// 失/愈判定矩阵（见 spec 接口约定 → 1.7 失/愈判定矩阵）：
//   - 自愈（立即，无防抖）：收到 HTTP 响应且 status < 500（含 2xx/3xx/401/403/
//     业务 4xx）→ markGatewayHealthy()。基于"收到响应"，即使 request() 因
//     !res.ok 抛业务错误也要先 heal。任何 heal 清零失败计数。
//   - 失败（防抖，连续 2 次才升级）：网络 reject / 超时 / 5xx → 计数 +1；
//     连续 2 次 → markGatewayUnreachable(getGatewayHttpUrl(), reason)。
//   - 5xx 既不 heal 也计入失败（与探针矩阵一致）。
// ────────────────────────────────────────────────────────────────────

/** 连续网络类失败计数；任何 heal 信号清零 */
let consecutiveGatewayFailures = 0;

/** 防抖阈值：连续 N 次网络类失败才升级为 unreachable */
const GATEWAY_FAILURE_THRESHOLD = 2;

/** 收到响应：按 status 判定 heal 或计入失败（5xx） */
function recordGatewayResponse(status: number): void {
  if (status >= 500) {
    recordGatewayFailure(`服务端错误 ${status}`);
    return;
  }
  // status < 500：收到响应即通道可达 → 立即自愈
  consecutiveGatewayFailures = 0;
  markGatewayHealthy();
}

/** 网络 reject / 超时 / 5xx：失败计数 +1，达到阈值升级 unreachable */
function recordGatewayFailure(reason: string): void {
  consecutiveGatewayFailures += 1;
  if (consecutiveGatewayFailures >= GATEWAY_FAILURE_THRESHOLD) {
    markGatewayUnreachable(getGatewayHttpUrl(), reason);
  }
}

/** 测试辅助：重置失败计数，避免测试顺序污染。production 不应调用。 */
export function __resetGatewayFailureCountForTest(): void {
  consecutiveGatewayFailures = 0;
}

/** 主动续期：token 剩余 <10 分钟时后台静默 refresh */
async function ensureFreshToken(): Promise<void> {
  const auth = await getAuth();
  const token = auth.getAccessToken();
  if (!token) return;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return;
    const payload = JSON.parse(atob(parts[1]));
    const expiresIn = payload.exp * 1000 - Date.now();
    if (expiresIn > 0 && expiresIn < 10 * 60 * 1000) {
      await tryRefreshToken();
    }
  } catch { /* token 解析失败，跳过主动续期 */ }
}

async function request<T>(
  method: string,
  path: string,
  body?: any,
  _isRetry = false,
  expectedUserId?: string,
): Promise<T> {
  const auth = await getAuth();
  const verifyUser = () => {
    if (expectedUserId !== undefined && auth.getCurrentUser()?.id !== expectedUserId) {
      throw new Error("登录账号已变更");
    }
  };
  verifyUser();

  // 主动续期（不对 auth 路径和重试请求执行）
  if (!_isRetry && !path.includes("/auth/")) {
    await ensureFreshToken();
  }

  const base = getGatewayHttpUrl();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  // Add Authorization header if logged in
  verifyUser();
  const token = auth.getAccessToken();
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    // 主动取消（AbortError）不代表通道故障，不计入失败
    if ((e as Error)?.name === "AbortError") throw e;
    // 网络 reject / 超时：计入失败（防抖），再向上抛出
    recordGatewayFailure("无法连接服务器");
    throw e;
  }

  // fix-gateway-url-mismatch 场景 1.7：heal 前必须先排除拦截页——
  // Capacitor WebView 拦截 localhost 时会返回 HTTP-200 的本地 HTML 页，
  // 此时网关实际不可达，必须计失败而非自愈（否则 banner 被误清除，
  // 静默失败重演）。非 JSON 响应先读 body 探测 HTML。
  const ct = res.headers.get("content-type") ?? "";
  let nonJsonBody: string | null = null;
  if (!ct.includes("application/json")) {
    nonJsonBody = await res.text().catch(() => "");
    if (nonJsonBody.includes("<!DOCTYPE") || nonJsonBody.includes("<html")) {
      recordGatewayFailure("收到拦截页（HTML）响应");
      throw new Error(
        `无法连接 Gateway（${base}），请在设置中配置正确的服务器地址`,
      );
    }
  }

  // 收到真实网关响应即按 status 判定失/愈。
  // 必须在 !res.ok 抛错前执行——业务 4xx（如 409）仍代表通道可达。
  recordGatewayResponse(res.status);

  // 401: try refresh once
  if (res.status === 401 && !_isRetry && !path.includes("/auth/")) {
    verifyUser();
    const refreshed = await tryRefreshToken();
    verifyUser();
    if (refreshed) {
      return request<T>(method, path, body, true, expectedUserId);
    }
    // Refresh failed — clear auth（会触发 auth:logout 事件）and throw
    await auth.logout("token_expired");
    throw new Error("登录已过期，请重新登录");
  }

  if (!res.ok) {
    const err = ct.includes("application/json")
      ? await res.json().catch(() => null)
      : null;
    const e = new Error(err?.error ?? `API error ${res.status}`) as Error & { status?: number };
    e.status = res.status;
    throw e;
  }

  // 非 JSON 响应：body 已在上方 HTML 守卫处读取（nonJsonBody），此处复用
  if (!ct.includes("application/json")) {
    const text = nonJsonBody ?? "";
    // Some endpoints may return no content (204)
    if (res.status === 204 || text.length === 0) {
      return undefined as T;
    }
    // Try parsing as JSON anyway (some servers omit content-type)
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`API 返回了非 JSON 数据 (${res.status})`);
    }
  }

  return res.json();
}

let pendingRefresh: { token: string; promise: Promise<boolean> } | null = null;

async function tryRefreshToken(): Promise<boolean> {
  const auth = await getAuth();
  const token = auth.getRefreshTokenValue();
  if (!token) return false;
  if (pendingRefresh?.token === token) return pendingRefresh.promise;
  const promise = doRefresh(auth, token);
  pendingRefresh = { token, promise };
  try {
    return await promise;
  } finally {
    if (pendingRefresh?.promise === promise) pendingRefresh = null;
  }
}

async function doRefresh(auth: Awaited<ReturnType<typeof getAuth>>, token: string): Promise<boolean> {
  try {
    const { refreshToken } = await import("./api/auth");
    const result = await refreshToken(token);
    if (auth.getRefreshTokenValue() !== token) return false;
    await auth.updateTokens(result.accessToken, result.refreshToken);
    return true;
  } catch {
    return false;
  }
}

export const api = {
  get: <T>(path: string, expectedUserId?: string) => request<T>("GET", path, undefined, false, expectedUserId),
  post: <T>(path: string, body?: any, expectedUserId?: string) => request<T>("POST", path, body, false, expectedUserId),
  put: <T>(path: string, body?: any) => request<T>("PUT", path, body),
  patch: <T>(path: string, body?: any, expectedUserId?: string) => request<T>("PATCH", path, body, false, expectedUserId),
  delete: <T>(path: string, body?: any, expectedUserId?: string) => request<T>("DELETE", path, body, false, expectedUserId),
};
