/**
 * E2E 验收测试：录音卡「AI 处理中」修复（僵尸记录分流清扫）
 *
 * 覆盖 spec: specs/fix-processing-stuck.md
 *
 * 验收场景：
 *   1. 无 transcript 的 processing 僵尸 record → 内部端点触发清扫 → 置为 pending_retry
 *      → 时间线卡片显示「录音未处理」+ 重试按钮（而非永久「AI 处理中」骨架）
 *   2. 内部端点鉴权：无凭证 401
 *
 * 前置条件：
 *   - pnpm dev（前端 localhost:3000）
 *   - cd gateway && pnpm dev（后端 localhost:3001，含 RDS 配置，
 *     INTERNAL_API_TOKEN 缺省回落 e2e-internal-token）
 *
 * 运行：npx playwright test e2e/processing-stuck.spec.ts --reporter=list
 */

import { test, expect, type Page } from "@playwright/test";
import { execSync } from "node:child_process";
import { join } from "node:path";

const WEB = process.env.WEB_URL ?? "http://localhost:3000";
const GW = process.env.GW_URL ?? "http://localhost:3001";
const INTERNAL_TOKEN = process.env.INTERNAL_API_TOKEN ?? "e2e-internal-token";
const GATEWAY_DIR = join(__dirname, "..", "gateway");

test.use({
  viewport: { width: 390, height: 844 }, // 移动端：首页即时间线
  channel: "chrome",
});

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

async function registerAndLogin() {
  const phone = `136${Date.now().toString().slice(-8)}`;
  await gw("POST", "/api/v1/auth/register", { phone, password });
  const { data } = await gw("POST", "/api/v1/auth/login", { phone, password });
  const token = (data?.accessToken ?? data?.token) as string;
  expect(token).toBeTruthy();
  return { token, userId: data?.user?.id as string, user: data?.user };
}

/** 把 record 的 updated_at 老化到 N 分钟前（模拟僵尸） */
function ageRecord(recordId: string, minutesAgo: number) {
  execSync(`npx tsx scripts/age-record.ts ${recordId} ${minutesAgo}`, {
    cwd: GATEWAY_DIR,
    stdio: "pipe",
  });
}

async function waitForIdle(page: Page, ms = 800) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(ms);
}

test.describe("录音卡 AI 处理中修复", () => {
  test("行为 1: 无 transcript 的 processing 僵尸 → 清扫为 pending_retry → 卡片可重试", async ({ page }) => {
    test.setTimeout(90000);
    const { token, userId, user } = await registerAndLogin();
    const auth = { Authorization: `Bearer ${token}` };

    // 播种：一条卡在 processing 且无 transcript 的录音 record
    const created = await gw(
      "POST", "/api/v1/records",
      { client_id: crypto.randomUUID(), status: "processing", source: "voice", duration_seconds: 8 },
      auth,
    );
    expect(created.status).toBe(201);
    const recordId = created.data.id as string;

    // 老化到 15 分钟前（超过 processing 10min 阈值）
    ageRecord(recordId, 15);

    // 内部端点触发清扫
    const sweep = await gw(
      "POST", "/api/v1/ops/sweep-stale",
      undefined,
      { Authorization: `Bearer ${INTERNAL_TOKEN}` },
    );
    expect(sweep.status).toBe(200);
    expect(sweep.data.swept).toBeGreaterThanOrEqual(1);

    // 无 transcript 的 processing 僵尸 → pending_retry（可重试恢复）
    const detail = await gw("GET", `/api/v1/records/${recordId}`, undefined, auth);
    expect(detail.data.status).toBe("pending_retry");

    // 前端：时间线卡片显示「录音未处理」+ 重试按钮，而非「AI 处理中」骨架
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

    await expect(page.getByText("录音未处理").first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole("button", { name: "重试" }).first()).toBeVisible();
    // 不应再显示「AI 处理中」骨架
    await expect(page.getByText("AI 处理中...")).toHaveCount(0);
  });

  test("行为 2: 清扫端点无凭证 → 401", async () => {
    const res = await gw("POST", "/api/v1/ops/sweep-stale");
    expect(res.status).toBe(401);
  });
});
