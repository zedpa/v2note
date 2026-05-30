/**
 * gateway-url 单元测试
 *
 * regression: fix-gateway-url-mismatch
 *
 * 覆盖：
 *   - WS / HTTP URL 独立优先级链
 *   - localStorage 覆盖
 *   - env 解析
 *   - 仅设 HTTP、未设 WS → ws://localhost:3001 默认 + console.warn
 *   - 仅设 WS、未设 HTTP → HTTP 自动派生（向后兼容）
 *   - 都未设 → 双默认值
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const STORAGE_WS_KEY = "voicenote:gatewayUrl";
const STORAGE_HTTP_KEY = "voicenote:gatewayHttpUrl";

describe("gateway-url [regression: fix-gateway-url-mismatch]", () => {
  // 保存原 env，便于测试隔离
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    if (typeof window !== "undefined") {
      localStorage.clear();
    }
    // 清理可能影响的 env
    delete process.env.NEXT_PUBLIC_GATEWAY_URL;
    delete process.env.NEXT_PUBLIC_GATEWAY_HTTP_URL;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    if (typeof window !== "undefined") {
      localStorage.clear();
    }
    vi.restoreAllMocks();
  });

  describe("getGatewayWsUrl()", () => {
    it("should_return_localStorage_value_when_ws_override_set", async () => {
      localStorage.setItem(STORAGE_WS_KEY, "ws://override.example.com");
      const mod = await import("./gateway-url");
      expect(mod.getGatewayWsUrl()).toBe("ws://override.example.com");
    });

    it("should_return_env_value_when_no_localStorage_override", async () => {
      process.env.NEXT_PUBLIC_GATEWAY_URL = "ws://env.example.com";
      const mod = await import("./gateway-url");
      expect(mod.getGatewayWsUrl()).toBe("ws://env.example.com");
    });

    it("should_return_default_localhost_when_no_env_no_localStorage", async () => {
      const mod = await import("./gateway-url");
      expect(mod.getGatewayWsUrl()).toBe("ws://localhost:3001");
    });

    it("should_normalize_http_prefix_to_ws_when_url_starts_with_http", async () => {
      localStorage.setItem(STORAGE_WS_KEY, "http://example.com");
      const mod = await import("./gateway-url");
      expect(mod.getGatewayWsUrl()).toBe("ws://example.com");
    });

    it("should_normalize_https_prefix_to_wss_when_url_starts_with_https", async () => {
      localStorage.setItem(STORAGE_WS_KEY, "https://example.com");
      const mod = await import("./gateway-url");
      expect(mod.getGatewayWsUrl()).toBe("wss://example.com");
    });
  });

  describe("getGatewayHttpUrl() — 独立优先级链 [scenario 2.2 / 2.3]", () => {
    it("should_use_localStorage_http_override_when_set", async () => {
      // localStorage 独立覆盖 HTTP，不影响 WS
      localStorage.setItem(STORAGE_HTTP_KEY, "http://http-only.example.com");
      localStorage.setItem(STORAGE_WS_KEY, "ws://ws-only.example.com");
      const mod = await import("./gateway-url");
      expect(mod.getGatewayHttpUrl()).toBe("http://http-only.example.com");
      expect(mod.getGatewayWsUrl()).toBe("ws://ws-only.example.com");
    });

    it("should_use_NEXT_PUBLIC_GATEWAY_HTTP_URL_env_when_no_localStorage_http_override", async () => {
      // scenario 2.2: 同时配置 WS 和 HTTP env → 各自独立
      process.env.NEXT_PUBLIC_GATEWAY_URL = "ws://47.99.68.126:3001";
      process.env.NEXT_PUBLIC_GATEWAY_HTTP_URL = "http://v2note.online";
      const mod = await import("./gateway-url");
      expect(mod.getGatewayWsUrl()).toBe("ws://47.99.68.126:3001");
      expect(mod.getGatewayHttpUrl()).toBe("http://v2note.online");
    });

    it("should_derive_http_from_ws_when_no_http_config_provided", async () => {
      // scenario 2.1 / 边界: 仅设 WS → HTTP 自动派生（向后兼容 v0.3.x）
      process.env.NEXT_PUBLIC_GATEWAY_URL = "ws://v2note.online";
      const mod = await import("./gateway-url");
      expect(mod.getGatewayHttpUrl()).toBe("http://v2note.online");
    });

    it("should_derive_https_from_wss_when_ws_url_is_wss", async () => {
      process.env.NEXT_PUBLIC_GATEWAY_URL = "wss://v2note.online";
      const mod = await import("./gateway-url");
      expect(mod.getGatewayHttpUrl()).toBe("https://v2note.online");
    });

    it("should_use_default_ws_and_warn_when_only_http_env_set", async () => {
      // 边界: 仅设 HTTP、未设 WS → 使用 ws://localhost:3001 默认 + console.warn
      process.env.NEXT_PUBLIC_GATEWAY_HTTP_URL = "http://my-http.example.com";
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const mod = await import("./gateway-url");
      expect(mod.getGatewayWsUrl()).toBe("ws://localhost:3001");
      expect(mod.getGatewayHttpUrl()).toBe("http://my-http.example.com");
      expect(warnSpy).toHaveBeenCalled();
      // 警告应至少提到 WS 默认值
      const warningText = warnSpy.mock.calls.map((c) => c.join(" ")).join("\n");
      expect(warningText.toLowerCase()).toMatch(/ws|gateway/);
    });

    it("should_prefer_localStorage_http_over_env_http", async () => {
      process.env.NEXT_PUBLIC_GATEWAY_HTTP_URL = "http://env-http.example.com";
      localStorage.setItem(STORAGE_HTTP_KEY, "http://ls-http.example.com");
      const mod = await import("./gateway-url");
      expect(mod.getGatewayHttpUrl()).toBe("http://ls-http.example.com");
    });

    it("should_keep_http_independent_when_ws_localStorage_override_set_but_no_http_override", async () => {
      // 边界: localStorage 覆盖 WS 但未覆盖 HTTP → HTTP 仍按 env 走（独立优先级）
      process.env.NEXT_PUBLIC_GATEWAY_HTTP_URL = "http://env-http.example.com";
      localStorage.setItem(STORAGE_WS_KEY, "ws://ls-ws.example.com");
      const mod = await import("./gateway-url");
      expect(mod.getGatewayWsUrl()).toBe("ws://ls-ws.example.com");
      expect(mod.getGatewayHttpUrl()).toBe("http://env-http.example.com");
    });
  });

  describe("setGatewayUrl() / clearGatewayUrl()", () => {
    it("should_persist_ws_override_when_setGatewayUrl_called", async () => {
      const mod = await import("./gateway-url");
      mod.setGatewayUrl("ws://new.example.com");
      expect(localStorage.getItem(STORAGE_WS_KEY)).toBe("ws://new.example.com");
    });

    it("should_remove_ws_override_when_clearGatewayUrl_called", async () => {
      localStorage.setItem(STORAGE_WS_KEY, "ws://old.example.com");
      const mod = await import("./gateway-url");
      mod.clearGatewayUrl();
      expect(localStorage.getItem(STORAGE_WS_KEY)).toBeNull();
    });
  });
});
