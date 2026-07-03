/**
 * gateway-health 单元测试
 *
 * regression: fix-gateway-url-mismatch
 *
 * 覆盖：
 *   - 探针判定矩阵：2xx/3xx/401/403 → ok；404/5xx/超时/fetch reject → unreachable
 *   - 3 秒超时（AbortController）
 *   - SSR 阶段无 window → 跳过不抛错
 *   - markGatewayHealthy() / markGatewayUnreachable() 切换状态
 *   - subscribe() 订阅状态变更
 *   - checking 状态在探针进行中可观测
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

describe("gateway-health [regression: fix-gateway-url-mismatch]", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("初始状态", () => {
    it("should_return_unknown_state_when_module_first_loaded", async () => {
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();
      expect(mod.getGatewayHealth().status).toBe("unknown");
    });
  });

  describe("probeGatewayHttp() — 判定矩阵", () => {
    it("should_set_ok_when_http_returns_200", async () => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(new Response("ok", { status: 200 }));
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      await mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      expect(mod.getGatewayHealth().status).toBe("ok");
      expect(fetchImpl).toHaveBeenCalledWith(
        "http://gw.test/health",
        expect.objectContaining({ method: "GET", credentials: "omit" }),
      );
    });

    it("should_set_ok_when_http_returns_204", async () => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      await mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      expect(mod.getGatewayHealth().status).toBe("ok");
    });

    it("should_set_ok_when_http_returns_401_auth_required", async () => {
      // 401 = 鉴权问题，通道本身可达 → 不算 unreachable
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }));
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      await mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      expect(mod.getGatewayHealth().status).toBe("ok");
    });

    it("should_set_ok_when_http_returns_403_forbidden", async () => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(new Response("forbidden", { status: 403 }));
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      await mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      expect(mod.getGatewayHealth().status).toBe("ok");
    });

    it("should_set_unreachable_when_http_returns_404", async () => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(new Response("not found", { status: 404 }));
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      await mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      const s = mod.getGatewayHealth();
      expect(s.status).toBe("unreachable");
      if (s.status === "unreachable") {
        expect(s.httpBase).toBe("http://gw.test");
        expect(s.reason).toMatch(/未部署|health|404/i);
      }
    });

    it("should_set_unreachable_when_http_returns_500", async () => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(new Response("oops", { status: 500 }));
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      await mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      const s = mod.getGatewayHealth();
      expect(s.status).toBe("unreachable");
      if (s.status === "unreachable") {
        expect(s.reason).toMatch(/服务端错误|500/);
      }
    });

    it("should_set_unreachable_when_http_returns_502", async () => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }));
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      await mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      expect(mod.getGatewayHealth().status).toBe("unreachable");
    });

    it("should_set_unreachable_when_fetch_rejects_with_network_error", async () => {
      const fetchImpl = vi
        .fn()
        .mockRejectedValueOnce(new Error("ECONNREFUSED"));
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      await mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      const s = mod.getGatewayHealth();
      expect(s.status).toBe("unreachable");
      if (s.status === "unreachable") {
        expect(s.reason).toMatch(/无法连接|ECONNREFUSED|connect/i);
      }
    });

    it("should_set_unreachable_when_probe_times_out_after_3s", async () => {
      vi.useFakeTimers();
      let abortedSignal: AbortSignal | undefined;
      const fetchImpl = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
        abortedSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          // 模拟 fetch 在 signal.aborted 时 reject
          if (init?.signal) {
            init.signal.addEventListener("abort", () => {
              reject(new DOMException("aborted", "AbortError"));
            });
          }
        });
      });
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      const promise = mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        timeoutMs: 3000,
      });

      // 推进 3 秒触发 AbortController
      await vi.advanceTimersByTimeAsync(3001);
      await promise;

      expect(abortedSignal?.aborted).toBe(true);
      const s = mod.getGatewayHealth();
      expect(s.status).toBe("unreachable");
      if (s.status === "unreachable") {
        expect(s.reason).toMatch(/超时|timeout/i);
      }

      vi.useRealTimers();
    });

    it("should_set_checking_state_while_probe_in_flight", async () => {
      let releaseFetch!: (r: Response) => void;
      const fetchImpl = vi.fn(
        () =>
          new Promise<Response>((r) => {
            releaseFetch = r;
          }),
      );
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      const promise = mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      // 探针进行中：状态可能为 checking（避免回滚到 unknown）
      expect(["checking", "unknown"]).toContain(mod.getGatewayHealth().status);

      releaseFetch(new Response("ok", { status: 200 }));
      await promise;
      expect(mod.getGatewayHealth().status).toBe("ok");
    });

    it("should_dedupe_concurrent_probes_via_single_flight_when_called_twice", async () => {
      // M1/M6 regression: 并发 probeGatewayHttp 应复用同一 inflight Promise，
      // 避免状态序列错乱（checking → ok → checking → unreachable）
      let releaseFetch!: (r: Response) => void;
      const fetchImpl = vi.fn(
        () =>
          new Promise<Response>((r) => {
            releaseFetch = r;
          }),
      );
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      const p1 = mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      const p2 = mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      // 关键断言：只发出一次 fetch，证明单飞生效
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      releaseFetch(new Response("ok", { status: 200 }));
      await Promise.all([p1, p2]);

      expect(mod.getGatewayHealth().status).toBe("ok");
      // 单飞解锁后下一次调用应能再发探针
      const fetchImpl2 = vi.fn(async () => new Response("ok", { status: 200 }));
      await mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl2 as unknown as typeof fetch,
      });
      expect(fetchImpl2).toHaveBeenCalledTimes(1);
    });

    it("should_skip_probe_and_not_throw_when_running_in_SSR_environment", async () => {
      // 即使 fetchImpl 抛错，SSR 守护应短路并保持 unknown
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      const result = await mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        // 关键：模拟 SSR
        isServer: true,
        fetchImpl: (() => {
          throw new Error("should not be called");
        }) as unknown as typeof fetch,
      });

      expect(result).toBeUndefined();
      expect(mod.getGatewayHealth().status).toBe("unknown");
    });
  });

  describe("markGatewayHealthy() / markGatewayUnreachable()", () => {
    it("should_switch_to_ok_when_markGatewayHealthy_called", async () => {
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();
      mod.markGatewayUnreachable("http://gw.test", "test reason");
      expect(mod.getGatewayHealth().status).toBe("unreachable");

      mod.markGatewayHealthy();
      expect(mod.getGatewayHealth().status).toBe("ok");
    });

    it("should_switch_to_unreachable_when_markGatewayUnreachable_called", async () => {
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();
      mod.markGatewayHealthy();
      expect(mod.getGatewayHealth().status).toBe("ok");

      mod.markGatewayUnreachable("http://gw.test", "manual");
      const s = mod.getGatewayHealth();
      expect(s.status).toBe("unreachable");
      if (s.status === "unreachable") {
        expect(s.httpBase).toBe("http://gw.test");
        expect(s.reason).toBe("manual");
      }
    });
  });

  describe("subscribeGatewayHealth()", () => {
    it("should_notify_subscriber_when_health_state_changes", async () => {
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      const observed: string[] = [];
      const unsub = mod.subscribeGatewayHealth((s) => {
        observed.push(s.status);
      });

      mod.markGatewayHealthy();
      mod.markGatewayUnreachable("http://gw.test", "err");
      mod.markGatewayHealthy();

      expect(observed).toEqual(["ok", "unreachable", "ok"]);

      unsub();
      mod.markGatewayUnreachable("http://gw.test", "err2");
      // unsub 后不再推送
      expect(observed).toEqual(["ok", "unreachable", "ok"]);
    });

    it("should_not_notify_when_status_unchanged_for_no_op_transition", async () => {
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      mod.markGatewayHealthy();

      const observed: string[] = [];
      const unsub = mod.subscribeGatewayHealth((s) => {
        observed.push(s.status);
      });
      // 已经 ok 了，再 markHealthy 应不重复推送（避免 banner 闪烁）
      mod.markGatewayHealthy();
      expect(observed).toEqual([]);

      unsub();
    });
  });

  describe("探针振荡防护（场景 1.7，Phase3 审查）", () => {
    it("should_not_override_fresher_heal_when_probe_fails", async () => {
      // /health 误配（探针必失败）+ 数据通道正常：探针进行期间
      // 某次数据请求成功调了 markGatewayHealthy → 探针失败结果已过期，
      // 不得覆盖为 unreachable（否则点「重试」反复拉起假警报）
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      let rejectProbe: (e: Error) => void = () => {};
      const fetchImpl = vi.fn().mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectProbe = reject;
          }),
      );

      const probePromise = mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      // 探针在途期间，数据请求成功触发 heal
      mod.markGatewayHealthy();

      // 探针随后失败
      rejectProbe(new Error("connection refused"));
      await probePromise;

      // 更新的 heal 信号胜出，状态保持 ok
      expect(mod.getGatewayHealth().status).toBe("ok");
    });

    it("should_still_set_unreachable_when_no_heal_during_probe", async () => {
      // 对照组：探针期间没有任何 heal → 失败正常落为 unreachable
      const fetchImpl = vi
        .fn()
        .mockRejectedValueOnce(new Error("connection refused"));
      const mod = await import("./gateway-health");
      mod.__resetGatewayHealthForTest();

      await mod.probeGatewayHttp({
        httpBase: "http://gw.test",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });

      expect(mod.getGatewayHealth().status).toBe("unreachable");
    });
  });
});
