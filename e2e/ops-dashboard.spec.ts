/**
 * E2E 验收测试：运营仪表盘（Ops Dashboard）— AI-Native Ops Phase 5
 *
 * 覆盖 spec: specs/ops-dashboard.md
 *
 * 验收场景：
 *   1. 未登录打开 /ops → 显示「无权限」，不显示反馈数据
 *   2. 接口权限分层：无凭证 401 / 普通用户 403 / 内部 token 200（含四部分数据）
 *   3. 仪表盘渲染：拦截概览接口注入数据 → 漏斗卡片/最近反馈/发版列表/核心指标
 *
 * 前置条件：
 *   - pnpm dev（前端 localhost:3000）
 *   - cd gateway && pnpm dev（后端 localhost:3001，非 production，
 *     INTERNAL_API_TOKEN 缺省回落 e2e-internal-token）
 *
 * 运行：npx playwright test e2e/ops-dashboard.spec.ts --reporter=list
 */

import { test, expect, type Page, type BrowserContext } from "@playwright/test";

const WEB = process.env.WEB_URL ?? "http://localhost:3000";
const GW = process.env.GW_URL ?? "http://localhost:3001";
const INTERNAL_TOKEN = process.env.INTERNAL_API_TOKEN ?? "e2e-internal-token";

test.use({
  viewport: { width: 1280, height: 800 }, // 桌面端运营场景
  channel: "chrome",
});

const phone = `139${Date.now().toString().slice(-8)}`;
const password = "test123456";

async function gw(
  method: string,
  path: string,
  body?: any,
  headers?: Record<string, string>,
) {
  const res = await fetch(`${GW}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function waitForIdle(page: Page, ms = 800) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(ms);
}

/** 注册 + 登录，返回 accessToken（方式 B：纯 API，不碰 UI 冷启动） */
async function registerAndGetToken(): Promise<string> {
  await gw("POST", "/api/v1/auth/register", { phone, password });
  const { data } = await gw("POST", "/api/v1/auth/login", { phone, password });
  const token = (data?.accessToken ?? data?.token) as string;
  expect(token).toBeTruthy();
  return token;
}

function authHeaders(token: string) {
  return { Authorization: `Bearer ${token}` };
}

const FIXTURE = {
  feedback: {
    byStatus: {
      received: 2,
      fixing: 1,
      fixed_pending_release: 1,
      awaiting_confirm: 3,
      closed: 10,
      duplicate: 4,
      reopened: 1,
    },
    totals: { total: 22, inApp: 18, sentry: 4, linkedIssue: 15 },
    recent: [
      {
        id: "fb-1",
        title: "录音上传失败",
        description: "长按录音松开后一直转圈",
        source: "in-app",
        severity: "P1",
        status: "awaiting_confirm",
        githubIssue: 123,
        createdAt: "2026-09-13T10:00:00.000Z",
      },
      {
        id: "fb-2",
        title: null,
        description: "时间线偶现白屏需要杀掉重进",
        source: "sentry",
        severity: "P2",
        status: "fixing",
        githubIssue: null,
        createdAt: "2026-09-12T08:30:00.000Z",
      },
    ],
  },
  releases: [
    {
      id: "rel-1",
      version: "0.3.4",
      versionCode: 38,
      platform: "android",
      releaseType: "apk",
      isActive: true,
      createdAt: "2026-09-10T02:00:00.000Z",
    },
  ],
  metrics: {
    totalUsers: 56,
    activeUsers7d: 12,
    totalRecords: 3456,
    recordsLast24h: 78,
  },
};

test.describe("Ops Dashboard — 权限拦截", () => {
  test("行为 1: 未登录打开 /ops 显示无权限，不泄露数据", async ({ page }) => {
    await page.goto(WEB);
    // 确保未登录状态
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.goto(`${WEB}/ops`);
    await waitForIdle(page);

    await expect(page.getByText("无权限").first()).toBeVisible({ timeout: 10000 });
    // 不应出现任何反馈数据区
    await expect(page.getByText("最近反馈")).toHaveCount(0);
  });

  test("行为 2: 接口权限分层 401/403/200", async () => {
    // 无凭证 → 401
    const noAuth = await gw("GET", "/api/v1/ops/overview");
    expect(noAuth.status).toBe(401);

    // 普通用户 JWT → 403
    const token = await registerAndGetToken();
    const userRes = await gw("GET", "/api/v1/ops/overview", undefined, authHeaders(token));
    expect(userRes.status).toBe(403);

    // 内部 token → 200，含四部分
    const opsRes = await gw("GET", "/api/v1/ops/overview", undefined, authHeaders(INTERNAL_TOKEN));
    expect(opsRes.status).toBe(200);
    expect(opsRes.data).toHaveProperty("feedback.byStatus");
    expect(opsRes.data).toHaveProperty("feedback.recent");
    expect(opsRes.data).toHaveProperty("releases");
    expect(opsRes.data).toHaveProperty("metrics");
  });
});

test.describe("Ops Dashboard — 仪表盘渲染", () => {
  let page: Page;
  let context: BrowserContext;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    page = await context.newPage();

    // 登录（普通 token 即可，概览接口被拦截，不触发真实 403）
    const token = await registerAndGetToken();
    await page.goto(WEB);
    await page.evaluate((t) => {
      localStorage.setItem("voicenote:accessToken", t);
      localStorage.setItem("voicenote:user", JSON.stringify({ id: "e2e-admin", phone: "13900000000" }));
      sessionStorage.setItem("voicenote:sessionAlive", "1");
      localStorage.setItem("v2note:onboarded", "true");
    }, token);

    // 拦截概览接口注入 fixture
    await page.route("**/api/v1/ops/overview", (route) => {
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(FIXTURE),
      });
    });
  });

  test.afterAll(async () => { await page.close(); });

  test("行为 3: 渲染漏斗卡片 / 最近反馈 / 发版 / 指标", async () => {
    await page.goto(`${WEB}/ops`);
    await waitForIdle(page, 1500);

    // 状态漏斗卡片（状态文案 + 数量）
    await expect(page.getByText("待用户确认").first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText("已关闭").first()).toBeVisible();

    // 最近反馈：标题 + 无标题时描述摘要 + issue 编号
    await expect(page.getByText("录音上传失败")).toBeVisible();
    await expect(page.getByText(/时间线偶现白屏/)).toBeVisible();
    await expect(page.getByText(/#123/)).toBeVisible();

    // 发版列表
    await expect(page.getByText("0.3.4")).toBeVisible();

    // 核心指标（exact 匹配避免子串冲突，如 56 vs 3456）
    await expect(page.getByText("56", { exact: true })).toBeVisible(); // totalUsers
    await expect(page.getByText("78", { exact: true })).toBeVisible(); // recordsLast24h
  });
});
