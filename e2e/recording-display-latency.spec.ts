/**
 * E2E 验收测试：录音完成到上屏延迟修复
 *
 * 覆盖 spec: specs/fix-recording-display-latency.md
 *
 * 验收场景：
 *   1. 时间线含 pending_retry 记录 → 轮询自动启动（修复前不启动）
 *   2. WS 实时路径：asr.stop 后秒级建单 + client_id 幂等不重复
 *   3. HTTP retry-audio 兜底路径：完成后收到 process.result WS 推送 + 状态收敛 completed
 *
 * 前置条件：
 *   - pnpm dev（前端 localhost:3000）
 *   - cd gateway && pnpm dev（后端 localhost:3001，.env 含 DASHSCOPE_API_KEY）
 *   - Python + dashscope SDK（gateway/scripts/asr_realtime.py / asr_transcribe.py）
 *   - 语音资产：e2e/assets/test-speech.wav（SAPI 合成中文语音，16kHz 16bit mono）
 *
 * 运行：npx playwright test e2e/recording-display-latency.spec.ts --reporter=list
 */

import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WEB = process.env.WEB_URL ?? "http://localhost:3000";
const GW = process.env.GW_URL ?? "http://localhost:3001";
const WS_URL = GW.replace(/^http/, "ws");
const WAV_PATH = join(__dirname, "assets", "test-speech.wav");

test.use({
  viewport: { width: 390, height: 844 }, // 移动端：首页即时间线（桌面端默认写作视图）
  channel: "chrome",
});

const password = "test123456";

async function gw(
  method: string,
  path: string,
  body?: any,
  headers?: Record<string, string>,
  rawBody?: Buffer,
) {
  const res = await fetch(`${GW}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: rawBody ?? (body ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

/** 注册 + 登录，返回 token 与 userId */
async function registerAndLogin() {
  const phone = `138${Date.now().toString().slice(-8)}`;
  await gw("POST", "/api/v1/auth/register", { phone, password });
  const { data } = await gw("POST", "/api/v1/auth/login", { phone, password });
  const token = (data?.accessToken ?? data?.token) as string;
  const userId = data?.user?.id as string;
  expect(token).toBeTruthy();
  return { token, userId, user: data?.user };
}

function authHeaders(token: string) {
  return { Authorization: `Bearer ${token}` };
}

/** Node 侧 WS 客户端：auth 并收集消息 */
function connectWs(token: string): Promise<{ ws: WebSocket; messages: any[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const messages: any[] = [];
    const timer = setTimeout(() => reject(new Error("WS auth timeout")), 10000);
    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ type: "auth", payload: { token } }));
    });
    ws.addEventListener("message", (ev) => {
      if (typeof ev.data !== "string") return;
      let msg: any;
      try { msg = JSON.parse(ev.data); } catch { return; }
      messages.push(msg);
      if (msg.type === "auth.ok") {
        clearTimeout(timer);
        resolve({ ws, messages });
      }
      if (msg.type === "error" && msg.payload?.message === "Authentication failed") {
        clearTimeout(timer);
        reject(new Error("WS auth failed"));
      }
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("WS connect error"));
    });
  });
}

/** 等待 messages 数组中出现指定类型的消息 */
async function waitForMsg(
  messages: any[],
  type: string,
  timeoutMs: number,
  predicate?: (m: any) => boolean,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hit = messages.find((m) => m.type === type && (!predicate || predicate(m)));
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timeout waiting for WS message: ${type}`);
}

async function waitForIdle(page: Page, ms = 800) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(ms);
}

test.describe("录音上屏延迟修复", () => {
  test("行为 1: 时间线含 pending_retry 记录 → 轮询自动启动", async ({ page }) => {
    test.setTimeout(60000);
    const { token, userId, user } = await registerAndLogin();

    // 播种一条 pending_retry 记录（模拟 HTTP 推送已建单、音频未上传的中间态）
    const clientId = crypto.randomUUID();
    const created = await gw(
      "POST", "/api/v1/records",
      { client_id: clientId, status: "pending_retry", source: "voice", duration_seconds: 5 },
      authHeaders(token),
    );
    expect(created.status).toBe(201);

    // 统计 GET /api/v1/records 列表请求
    let listRequests = 0;
    page.on("request", (req) => {
      if (req.method() === "GET" && /\/api\/v1\/records$/.test(new URL(req.url()).pathname)) {
        listRequests += 1;
      }
    });

    // Token 注入绕过冷启动
    await page.goto(WEB);
    await page.evaluate(([t, u, uid]) => {
      localStorage.setItem("voicenote:accessToken", t);
      if (u) localStorage.setItem("voicenote:user", u);
      sessionStorage.setItem("voicenote:sessionAlive", "1");
      if (uid) {
        localStorage.setItem(`v2note:onboarded:${uid}`, "true");
        localStorage.setItem("v2note:onboarded", "true");
      }
    }, [token, user ? JSON.stringify(user) : "", userId ?? ""] as string[]);
    await page.goto(WEB);
    await waitForIdle(page);

    // 关闭可能存在的 first-run 遮罩 / 每日回顾弹窗
    const hint = page.getByText(/点击任意位置继续|点击任意位置完成/);
    if (await hint.isVisible({ timeout: 1500 }).catch(() => false)) {
      await page.mouse.click(195, 400);
      await waitForIdle(page, 500);
    }
    const dailyReview = page.locator('button:has-text("晚安")').first();
    if (await dailyReview.isVisible({ timeout: 2000 }).catch(() => false)) {
      await dailyReview.click();
      await waitForIdle(page, 500);
    }

    // 记录卡片可见（pending_retry → 卡片显示「录音未处理」）
    await expect(page.getByText("录音未处理").first()).toBeVisible({ timeout: 10000 });

    // 基线后等待 12s：轮询应产生 ≥2 次额外列表请求（轮询间隔 5s）
    const baseline = listRequests;
    await page.waitForTimeout(12000);
    expect(listRequests - baseline).toBeGreaterThanOrEqual(2);
  });

  test("行为 2: WS 实时路径 asr.stop 秒级建单 + client_id 幂等", async () => {
    test.setTimeout(90000);
    const { token } = await registerAndLogin();
    const clientId = crypto.randomUUID();

    const { ws, messages } = await connectWs(token);

    // asr.start 携带 clientId（修复核心：与本地 capture / HTTP 推送同一幂等键）
    ws.send(JSON.stringify({
      type: "asr.start",
      payload: { mode: "realtime", sourceContext: "timeline", sessionId: clientId, clientId },
    }));

    // 等 python 实时识别就绪
    await new Promise((r) => setTimeout(r, 3000));

    // 流式发送 PCM（去掉 44 字节 WAV header；3200B=100ms 音频，按 1× 实时速率）
    const pcm = readFileSync(WAV_PATH).subarray(44);
    const CHUNK = 3200;
    for (let off = 0; off < pcm.length; off += CHUNK) {
      ws.send(pcm.subarray(off, off + CHUNK));
      await new Promise((r) => setTimeout(r, 100));
    }

    const t0 = Date.now();
    ws.send(JSON.stringify({ type: "asr.stop", payload: {} }));

    // asr.done 应在 20s 内到达（实时复用：只剩尾包刷新，而非整段重转）
    const done = await waitForMsg(messages, "asr.done", 20000);
    const elapsed = Date.now() - t0;
    expect(done.payload.recordId).toBeTruthy();
    expect(done.payload.transcript.trim().length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(20000);

    // client_id 幂等：HTTP 推送以相同 client_id 建单 → 返回同一条记录
    const replay = await gw(
      "POST", "/api/v1/records",
      { client_id: clientId, status: "pending_retry", source: "voice" },
      authHeaders(token),
    );
    expect(replay.data.id).toBe(done.payload.recordId);

    // 记录内容正确：transcript 已写入
    const detail = await gw("GET", `/api/v1/records/${done.payload.recordId}`, undefined, authHeaders(token));
    expect(detail.data.transcript?.text?.length ?? 0).toBeGreaterThan(0);

    ws.close();
  });

  test("行为 3: HTTP retry-audio 路径完成 → process.result 推送 + 状态收敛", async () => {
    test.setTimeout(180000);
    const { token } = await registerAndLogin();
    const clientId = crypto.randomUUID();

    // 先建 WS 连接（接收 process.result 推送）
    const { ws, messages } = await connectWs(token);

    // HTTP 推送路径：建单（pending_retry）→ 上传音频
    const created = await gw(
      "POST", "/api/v1/records",
      { client_id: clientId, status: "pending_retry", source: "voice", duration_seconds: 9 },
      authHeaders(token),
    );
    expect(created.status).toBe(201);
    const recordId = created.data.id as string;

    const wav = readFileSync(WAV_PATH);
    const audioRes = await gw(
      "POST", `/api/v1/records/${recordId}/retry-audio`,
      undefined,
      { ...authHeaders(token), "Content-Type": "application/octet-stream" },
      wav,
    );
    expect(audioRes.status).toBe(200);
    expect(audioRes.data.transcript?.trim().length ?? 0).toBeGreaterThan(0);

    // 方案 2 验证：processEntry 完成后应收到 process.result WS 推送（修复前永远没有）
    await waitForMsg(messages, "process.result", 120000);

    // 状态收敛 completed
    const deadline = Date.now() + 60000;
    let status = "";
    while (Date.now() < deadline) {
      const detail = await gw("GET", `/api/v1/records/${recordId}`, undefined, authHeaders(token));
      status = detail.data.status;
      if (status === "completed") break;
      await new Promise((r) => setTimeout(r, 3000));
    }
    expect(status).toBe("completed");

    // 幂等回归：重放建单不产生新记录
    const replay = await gw(
      "POST", "/api/v1/records",
      { client_id: clientId, status: "pending_retry", source: "voice" },
      authHeaders(token),
    );
    expect(replay.data.id).toBe(recordId);

    ws.close();
  });
});
