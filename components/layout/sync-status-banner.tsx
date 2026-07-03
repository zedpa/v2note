"use client";

/**
 * SyncStatusBanner — 全局同步状态条
 *
 * regression: fix-cold-resume-silent-loss (Phase 7 §5.2)
 * regression: fix-gateway-url-mismatch（扩展 unreachable 状态 + 重试按钮）
 *
 * 行为契约：
 *   - gatewayHealth.status === "unreachable" → 红色条「同步通道异常」+「重试」按钮
 *     - 这是最高优先级（覆盖 offline / ws-unavailable）
 *     - 不暴露 httpBase / reason 给用户（避免内网信息泄露）
 *     - 点击重试 → 触发 probeGatewayHttp → 按钮变「检查中」直到探针返回
 *   - navigator.onLine === false → 灰色条「离线 · 已保存到本地，联网后自动同步」
 *   - 在线但 ws 连续 30 秒未能 OPEN → 黄色条「同步暂不可用 · 数据已安全保存」
 *   - 首次 mount 后前 15 秒 / resume 后前 15 秒 不显示 ws-unavailable
 *   - 状态恢复后条消失（无残影）
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useCallback,
} from "react";
import { cn } from "@/lib/utils";
import {
  getGatewayClient,
  type GatewayWsStatus,
} from "@/features/chat/lib/gateway-client";
import {
  getGatewayHealth,
  subscribeGatewayHealth,
  probeGatewayHttp,
  type GatewayHealthState,
} from "@/shared/lib/gateway-health";
import { getGatewayHttpUrl } from "@/shared/lib/gateway-url";

type BannerState = "hidden" | "offline" | "ws-unavailable";

const GRACE_MS = 15_000;
const WS_UNAVAILABLE_THRESHOLD_MS = 30_000;

/** 安全读取 navigator.onLine（SSR / 老浏览器降级为 true） */
function readOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine !== false;
}

export function SyncStatusBanner() {
  const [state, setState] = useState<BannerState>("hidden");
  // fix-gateway-url-mismatch：订阅 gateway 健康状态
  const [healthState, setHealthState] = useState<GatewayHealthState>(() =>
    getGatewayHealth(),
  );
  // 按钮 loading 态：用户点击重试时设为 true，探针返回后归位
  const [retrying, setRetrying] = useState(false);

  // 启动 / resume 时间戳；grace 窗口内禁止显示 ws-unavailable 条
  const graceStartRef = useRef<number>(Date.now());
  // 最近一次 ws 转入非 open 的时间戳；用于计算 30s 阈值
  const wsDownSinceRef = useRef<number | null>(null);
  // 当前 ws 状态快照
  const wsStatusRef = useRef<GatewayWsStatus>("closed");
  // online 状态快照
  const onlineRef = useRef<boolean>(readOnline());
  // 定期评估的定时器
  const tickTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // fix-gateway-url-mismatch：订阅 gateway-health 全局状态
  useEffect(() => {
    setHealthState(getGatewayHealth());
    const unsub = subscribeGatewayHealth((s) => setHealthState(s));
    return unsub;
  }, []);

  // 重试按钮回调：触发一次探针
  const handleRetry = useCallback(async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await probeGatewayHttp({ httpBase: getGatewayHttpUrl() });
    } catch {
      // probeGatewayHttp 本身不抛错；防御性 catch
    } finally {
      setRetrying(false);
    }
  }, [retrying]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    // 初始化 refs
    graceStartRef.current = Date.now();
    onlineRef.current = readOnline();

    let client: ReturnType<typeof getGatewayClient> | null = null;
    try {
      client = getGatewayClient();
      const initStatus = client.getStatus();
      wsStatusRef.current = initStatus;
      if (initStatus !== "open") wsDownSinceRef.current = Date.now();
    } catch {
      // gateway-client 不可用 → 按 closed 处理
      wsStatusRef.current = "closed";
      wsDownSinceRef.current = Date.now();
    }

    // 主评估函数：根据 online + ws + grace 决定显示什么
    const evaluate = () => {
      const now = Date.now();
      const inGrace = now - graceStartRef.current < GRACE_MS;

      // 1. offline 最高优先级（不受 grace 影响）
      if (!onlineRef.current) {
        setState("offline");
        return;
      }

      // 2. ws open → 隐藏
      if (wsStatusRef.current === "open") {
        wsDownSinceRef.current = null;
        setState("hidden");
        return;
      }

      // 3. 在线但 ws 不 open → 看是否达到 30s 阈值 + 已过 grace
      if (inGrace) {
        setState("hidden");
        return;
      }

      const downSince = wsDownSinceRef.current ?? now;
      if (now - downSince >= WS_UNAVAILABLE_THRESHOLD_MS) {
        setState("ws-unavailable");
      } else {
        setState("hidden");
      }
    };

    // 监听 online / offline
    const onOnline = () => {
      onlineRef.current = true;
      evaluate();
    };
    const onOffline = () => {
      onlineRef.current = false;
      evaluate();
    };

    // visibilitychange hidden → visible：重置 grace + down 计时（resume 语义）
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        graceStartRef.current = Date.now();
        // 若此刻仍不 open，重新开始计 30s 不可用窗口
        if (wsStatusRef.current !== "open") {
          wsDownSinceRef.current = Date.now();
        }
        evaluate();
      }
    };

    // ws 状态订阅
    const unsubStatus = client
      ? client.onStatusChange((s) => {
          wsStatusRef.current = s;
          if (s === "open") {
            wsDownSinceRef.current = null;
          } else if (wsDownSinceRef.current === null) {
            wsDownSinceRef.current = Date.now();
          }
          evaluate();
        })
      : () => {};

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);

    // 定期 tick：时间驱动（grace 过期 / 30s 阈值达成）需主动触发评估
    tickTimerRef.current = setInterval(evaluate, 1_000);

    // 立即跑一次
    evaluate();

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
      unsubStatus();
      if (tickTimerRef.current) {
        clearInterval(tickTimerRef.current);
        tickTimerRef.current = null;
      }
    };
  }, []);

  // fix-gateway-url-mismatch 场景 1.6：单条 banner invariant + 高度变量模型。
  // 三态（unreachable / offline / ws-unavailable）统一收敛到一个"当前可见
  // banner"描述符，保证同一时刻至多渲染一条。unreachable 优先级最高
  // （覆盖 offline / ws-unavailable），用户须先解决通道问题；retrying 期间
  // 继续显示 unreachable banner（按钮文案切到"检查中"），避免探针 checking 闪烁。
  const activeBanner: "unreachable" | "offline" | "ws-unavailable" | null =
    healthState.status === "unreachable" || retrying
      ? "unreachable"
      : state === "offline"
        ? "offline"
        : state === "ws-unavailable"
          ? "ws-unavailable"
          : null;

  // banner 的 DOM ref，用于测量实际高度写入 CSS 变量
  const bannerRef = useRef<HTMLDivElement | null>(null);

  // 场景 1.6：把 banner 实际高度写入根节点 --sync-banner-height（隐藏时归零）。
  // 各 fixed/sticky 顶栏消费该变量做 top 偏移，使 banner 与顶栏各占独立空间、
  // 互不遮挡。jsdom 无布局引擎（offsetHeight=0），遮挡视觉验收归 E2E。
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    if (activeBanner && bannerRef.current) {
      root.style.setProperty(
        "--sync-banner-height",
        `${bannerRef.current.offsetHeight}px`,
      );
    } else {
      root.style.setProperty("--sync-banner-height", "0px");
    }
    return () => {
      // 卸载 / 状态切换时归零，避免残留偏移把顶栏永久顶下去
      root.style.setProperty("--sync-banner-height", "0px");
    };
  }, [activeBanner]);

  if (activeBanner === "unreachable") {
    return (
      <div
        ref={bannerRef}
        role="alert"
        aria-live="assertive"
        data-testid="gateway-unreachable-banner"
        // 场景 1.6：safe-area 用 paddingTop 纳入 banner 盒模型（而非 top 偏移），
        // 使 offsetHeight 包含刘海高度 → --sync-banner-height 与实际占位一致，
        // 顶栏消费该变量后在刘海设备上也不会被遮挡
        style={{
          paddingTop: "calc(env(safe-area-inset-top, 0px) + 0.5rem)",
        }}
        className={cn(
          "fixed top-0 left-0 right-0 z-50 px-4 py-2 text-xs",
          "bg-red-600/95 text-white shadow-md",
          "flex items-center justify-between gap-3",
        )}
      >
        <div className="flex flex-col min-w-0 flex-1">
          <span className="font-medium">同步通道异常</span>
          <span className="opacity-90 text-[11px]">
            服务器地址或网络异常，点击重试或前往设置检查
          </span>
        </div>
        <button
          type="button"
          onClick={handleRetry}
          disabled={retrying}
          data-testid="gateway-unreachable-retry"
          className={cn(
            "shrink-0 rounded border border-white/40 px-3 py-1 text-[11px]",
            "hover:bg-white/10 transition-colors",
            "disabled:opacity-60 disabled:cursor-not-allowed",
          )}
          aria-label={retrying ? "正在检查同步通道" : "重试同步通道"}
        >
          {retrying ? "检查中" : "重试"}
        </button>
      </div>
    );
  }

  if (activeBanner === null) return null;

  const isOffline = activeBanner === "offline";
  return (
    <div
      ref={bannerRef}
      role="status"
      aria-live="polite"
      data-testid="sync-status-banner"
      data-state={activeBanner}
      // 场景 1.6：与 unreachable 一致，safe-area 用 paddingTop 纳入盒模型
      style={{
        paddingTop: "calc(env(safe-area-inset-top, 0px) + 0.375rem)",
      }}
      className={cn(
        "fixed top-0 left-0 right-0 z-50 px-4 py-1.5 text-xs text-center",
        "pointer-events-none select-none",
        isOffline
          ? "bg-muted-accessible/15 text-on-surface-muted"
          : "bg-amber-500/20 text-amber-100",
      )}
    >
      {isOffline
        ? "离线 · 已保存到本地，联网后自动同步"
        : "同步暂不可用 · 数据已安全保存"}
    </div>
  );
}
