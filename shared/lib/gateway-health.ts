/**
 * 网关健康状态（HTTP 通道可达性）。
 *
 * regression: fix-gateway-url-mismatch
 *
 * 职责：
 *   - 维护全局 GatewayHealthState（unknown / checking / ok / unreachable）
 *   - probeGatewayHttp() —— 3 秒超时的 GET /health 探针
 *   - markGatewayHealthy() / markGatewayUnreachable() —— 由 sync-orchestrator 联动
 *   - subscribeGatewayHealth() —— banner 订阅状态变更
 *
 * 判定矩阵（spec §3 边界条件）：
 *   2xx/3xx        → ok
 *   401 / 403      → ok（鉴权问题不算通道异常）
 *   404            → unreachable："服务端未部署 /health"
 *   5xx            → unreachable：`服务端错误 ${status}`
 *   fetch reject   → unreachable："无法连接服务器"
 *   3 秒超时       → unreachable："连接超时"
 *
 * SSR 守护：isServer=true 或无 window 时跳过探针，状态保持 unknown。
 * 完整诊断信息（httpBase / reason）仅写入 console.warn，不暴露给 banner UI。
 */

export type GatewayHealthState =
  | { status: "unknown" }
  | { status: "checking" }
  | { status: "ok"; checkedAt: number }
  | {
      status: "unreachable";
      httpBase: string;
      reason: string;
      checkedAt: number;
    };

type Subscriber = (state: GatewayHealthState) => void;

let currentState: GatewayHealthState = { status: "unknown" };
const subscribers = new Set<Subscriber>();
// M1/M6 fix：单飞防护，避免并发探针（如 bootstrap 探针未完 + 用户点重试）
// 导致状态序列错乱（checking → ok → checking → unreachable）
let inflightProbe: Promise<void> | null = null;

function emit(): void {
  for (const sub of subscribers) {
    try {
      sub(currentState);
    } catch (e) {
      // 单个 subscriber 抛错不影响其他订阅者
      // eslint-disable-next-line no-console
      console.warn("[gateway-health] subscriber threw", e);
    }
  }
}

function setState(next: GatewayHealthState): void {
  // 仅 status 不同或 unreachable 详情变化时才推送，避免 banner 闪烁
  const prev = currentState;
  if (statesEqual(prev, next)) return;
  currentState = next;
  emit();
}

function statesEqual(a: GatewayHealthState, b: GatewayHealthState): boolean {
  if (a.status !== b.status) return false;
  if (a.status === "unreachable" && b.status === "unreachable") {
    return a.httpBase === b.httpBase && a.reason === b.reason;
  }
  return true;
}

/** 读取当前网关健康状态（同步） */
export function getGatewayHealth(): GatewayHealthState {
  return currentState;
}

/**
 * 订阅状态变更。返回 unsubscribe 函数。
 * 注意：订阅时不会立即回放当前状态；调用方需先 getGatewayHealth() 拿初值。
 */
export function subscribeGatewayHealth(cb: Subscriber): () => void {
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
  };
}

/**
 * sync-orchestrator 联动入口：标记通道恢复正常。
 * 推送成功后调用，触发 banner 自动消失（spec 场景 1.5）。
 */
export function markGatewayHealthy(): void {
  setState({ status: "ok", checkedAt: Date.now() });
}

/**
 * sync-orchestrator 联动入口：标记通道异常。
 * 仅在网络/超时/5xx 类失败时调用；401/403/422 等鉴权或参数错误不触发。
 */
export function markGatewayUnreachable(httpBase: string, reason: string): void {
  setState({
    status: "unreachable",
    httpBase,
    reason,
    checkedAt: Date.now(),
  });
}

export interface ProbeOptions {
  /** 目标 HTTP base URL；调用方一般传 getGatewayHttpUrl() */
  httpBase: string;
  /** 自定义 fetch 实现，便于测试注入 */
  fetchImpl?: typeof fetch;
  /** 超时毫秒数，默认 3000（spec 接口约定） */
  timeoutMs?: number;
  /** SSR 守护：true 时跳过探针，状态保持 unknown */
  isServer?: boolean;
}

/**
 * 执行一次健康探针。
 *
 * 行为：
 *   - 进入 checking 状态（首次）
 *   - GET ${httpBase}/health，3 秒 AbortController 超时
 *   - 根据响应映射到 ok / unreachable
 *   - 通过 setState 通知订阅者
 *   - SSR 时短路返回 undefined，不改变状态
 *
 * 不抛错：所有失败路径都映射到 unreachable 状态，便于 UI 层直接订阅。
 */
export async function probeGatewayHttp(opts: ProbeOptions): Promise<void> {
  // SSR 守护：服务端渲染 / Node 测试无 window 时跳过
  const isServer = opts.isServer ?? typeof window === "undefined";
  if (isServer) return;

  // M1/M6 fix：若已有 inflight 探针，直接复用同一 Promise，避免重复 fetch
  // 与并发 setState 风暴
  if (inflightProbe) return inflightProbe;

  inflightProbe = runProbeOnce(opts).finally(() => {
    inflightProbe = null;
  });
  return inflightProbe;
}

async function runProbeOnce(opts: ProbeOptions): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 3000;
  const httpBase = opts.httpBase.replace(/\/+$/, "");
  // 场景 1.7 振荡防护：记录探针起点。若探针进行期间出现了更新的 heal 信号
  //（如某次数据请求成功调了 markGatewayHealthy），探针的 unreachable 结果
  // 已过期，不得覆盖——否则 /health 误配 + 数据通道正常时，点「重试」会
  // 反复拉起假警报。
  const probeStartedAt = Date.now();

  const setUnreachableUnlessFresherOk = (reason: string): void => {
    if (
      currentState.status === "ok" &&
      currentState.checkedAt >= probeStartedAt
    ) {
      return;
    }
    setState({
      status: "unreachable",
      httpBase,
      reason,
      checkedAt: Date.now(),
    });
  };
  const fetchImpl =
    opts.fetchImpl ??
    ((...args: Parameters<typeof fetch>) =>
      (globalThis as { fetch: typeof fetch }).fetch(...args));

  setState({ status: "checking" });

  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);

  try {
    let res: Response;
    try {
      res = await fetchImpl(`${httpBase}/health`, {
        method: "GET",
        credentials: "omit",
        signal: ctrl.signal,
      });
    } catch (e) {
      const reason = timedOut
        ? "连接超时"
        : `无法连接服务器：${(e as Error)?.message ?? String(e)}`;
      // eslint-disable-next-line no-console
      console.warn(
        `[gateway-health] probe failed for ${httpBase}: ${reason}`,
        e,
      );
      setUnreachableUnlessFresherOk(reason);
      return;
    }

    const status = res.status;
    // 2xx/3xx/401/403 → ok
    if (
      (status >= 200 && status < 400) ||
      status === 401 ||
      status === 403
    ) {
      setState({ status: "ok", checkedAt: Date.now() });
      return;
    }

    // 404 → 服务端未部署 /health
    if (status === 404) {
      const reason = "服务端未部署 /health";
      // eslint-disable-next-line no-console
      console.warn(`[gateway-health] ${httpBase}/health returned 404; ${reason}`);
      setUnreachableUnlessFresherOk(reason);
      return;
    }

    // 5xx → 服务端错误
    if (status >= 500) {
      const reason = `服务端错误 ${status}`;
      // eslint-disable-next-line no-console
      console.warn(`[gateway-health] ${httpBase}/health returned ${status}`);
      setUnreachableUnlessFresherOk(reason);
      return;
    }

    // 其他（如 400/422 等参数错误）→ 视为 ok（通道可达，是请求本身的问题）
    setState({ status: "ok", checkedAt: Date.now() });
  } finally {
    clearTimeout(timer);
  }
}

/** 测试辅助：重置全局状态。production 不应调用。 */
export function __resetGatewayHealthForTest(): void {
  currentState = { status: "unknown" };
  subscribers.clear();
  inflightProbe = null;
}
