/**
 * Runtime-configurable Gateway URL（WS + HTTP 独立优先级）。
 *
 * regression: fix-gateway-url-mismatch
 *
 * 优先级链：
 *   WS URL:
 *     localStorage["voicenote:gatewayUrl"]
 *     > process.env.NEXT_PUBLIC_GATEWAY_URL
 *     > "ws://localhost:3001"
 *
 *   HTTP URL:
 *     localStorage["voicenote:gatewayHttpUrl"]
 *     > process.env.NEXT_PUBLIC_GATEWAY_HTTP_URL
 *     > 从 WS URL 派生（ws://→http://, wss://→https://）
 *
 * 这一层允许 Android APK（构建期烘焙 env）在不重新打包的情况下指向真实服务器，
 * 同时支持 WS 与 HTTP 端点分离（生产场景：HTTP 走 nginx 反代，WS 直连）。
 */

const STORAGE_WS_KEY = "voicenote:gatewayUrl";
const STORAGE_HTTP_KEY = "voicenote:gatewayHttpUrl";

const ENV_WS_URL = process.env.NEXT_PUBLIC_GATEWAY_URL ?? "";
const ENV_HTTP_URL = process.env.NEXT_PUBLIC_GATEWAY_HTTP_URL ?? "";
const DEFAULT_WS_URL = "ws://localhost:3001";

/** 一次性 console.warn 标志，避免重复刷屏 */
let warnedWsDefaultUsed = false;

/** Ensure URL has ws:// or wss:// prefix */
function normalizeWsUrl(url: string): string {
  const trimmed = url.trim();
  if (/^wss?:\/\//.test(trimmed)) return trimmed;
  // Convert http(s):// → ws(s)://
  if (/^https:\/\//.test(trimmed)) return trimmed.replace(/^https:/, "wss:");
  if (/^http:\/\//.test(trimmed)) return trimmed.replace(/^http:/, "ws:");
  // Bare host:port → add ws://
  return `ws://${trimmed}`;
}

/** Ensure URL has http:// or https:// prefix */
function normalizeHttpUrl(url: string): string {
  const trimmed = url.trim();
  if (/^https?:\/\//.test(trimmed)) return trimmed;
  if (/^wss:\/\//.test(trimmed)) return trimmed.replace(/^wss:/, "https:");
  if (/^ws:\/\//.test(trimmed)) return trimmed.replace(/^ws:/, "http:");
  return `http://${trimmed}`;
}

/** 从 WS URL 派生 HTTP URL：ws→http, wss→https */
function deriveHttpFromWs(wsUrl: string): string {
  return wsUrl.replace(/^ws:/, "http:").replace(/^wss:/, "https:");
}

/** 读取 localStorage 安全包装（SSR 守护） */
function readLocalStorage(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Get the WebSocket gateway URL (ws:// or wss://).
 *
 * 优先级：localStorage > env > 默认值。
 * 若 env 仅设了 HTTP_URL 而未设 WS_URL → 退回默认 ws://localhost:3001，
 * 并 console.warn 提醒打包者补齐 WS env（仅警告一次）。
 */
export function getGatewayWsUrl(): string {
  const override = readLocalStorage(STORAGE_WS_KEY);
  if (override) return normalizeWsUrl(override);
  if (ENV_WS_URL) return normalizeWsUrl(ENV_WS_URL);

  // 仅设 HTTP、未设 WS → 退回默认并警告
  if (ENV_HTTP_URL && !warnedWsDefaultUsed) {
    warnedWsDefaultUsed = true;
    // eslint-disable-next-line no-console
    console.warn(
      "[gateway-url] NEXT_PUBLIC_GATEWAY_HTTP_URL is set but NEXT_PUBLIC_GATEWAY_URL (WS) is missing; falling back to default WS URL: " +
        DEFAULT_WS_URL,
    );
  }
  return DEFAULT_WS_URL;
}

/**
 * Get the HTTP gateway URL (http:// or https://).
 *
 * 优先级：localStorage["voicenote:gatewayHttpUrl"] > NEXT_PUBLIC_GATEWAY_HTTP_URL >
 * 从 WS URL 派生。后者保留 v0.3.x 单 URL 配置的向后兼容。
 */
export function getGatewayHttpUrl(): string {
  const override = readLocalStorage(STORAGE_HTTP_KEY);
  if (override) return normalizeHttpUrl(override);
  if (ENV_HTTP_URL) return normalizeHttpUrl(ENV_HTTP_URL);
  return deriveHttpFromWs(getGatewayWsUrl());
}

/** Override the gateway WS URL at runtime (persisted in localStorage). */
export function setGatewayUrl(url: string): void {
  if (typeof window !== "undefined") {
    localStorage.setItem(STORAGE_WS_KEY, url);
  }
}

/** Override the gateway HTTP URL at runtime (persisted in localStorage). */
export function setGatewayHttpUrl(url: string): void {
  if (typeof window !== "undefined") {
    localStorage.setItem(STORAGE_HTTP_KEY, url);
  }
}

/** Clear the runtime WS URL override (revert to env var). */
export function clearGatewayUrl(): void {
  if (typeof window !== "undefined") {
    localStorage.removeItem(STORAGE_WS_KEY);
  }
}

/** Clear the runtime HTTP URL override (revert to env var). */
export function clearGatewayHttpUrl(): void {
  if (typeof window !== "undefined") {
    localStorage.removeItem(STORAGE_HTTP_KEY);
  }
}

/** 测试辅助：重置一次性 warn 标志（避免测试顺序污染） */
export function __resetGatewayUrlWarnFlag(): void {
  warnedWsDefaultUsed = false;
}
