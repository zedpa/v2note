/**
 * E2E: fix-gateway-url-mismatch
 *
 * 验收行为：
 *   1. 端点正常时无告警 banner，录音正常成为日记
 *   2. HTTP base 不可达 → banner 显示 + 录音落地为「同步中」占位，重启仍在
 *   3. 用户点 banner「重试」按钮 → 检查中态 → 根据结果保持/消失
 *   4. 通道自动恢复 → 后台 sync 成功后 banner 自动消失（不需要点重试）
 *
 * 测试策略：
 *   - 用 playwright route 拦截 `/health` 与 `/api/v1/records` 模拟 HTTP 不可达 / 可达
 *   - WS 不拦截（沿用真实连接，与 bug 现场一致：WS 通 + HTTP 异常）
 */

import { test, expect, type Page, type BrowserContext } from "@playwright/test";

const WEB = process.env.WEB_URL ?? "http://localhost:3000";
const GW = process.env.GW_URL ?? "http://localhost:3001";

test.use({
  viewport: { width: 390, height: 844 },
  channel: "chrome",
});

const phone = `139${Date.now().toString().slice(-8)}`;
const password = "test123456";

async function gw(
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const res = await fetch(`${GW}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function waitForIdle(page: Page, ms = 800) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(ms);
}

async function registerAndLogin(page: Page): Promise<string> {
  await gw("POST", "/api/v1/auth/register", { phone, password });
  const { data } = await gw("POST", "/api/v1/auth/login", { phone, password });
  const d = data as { accessToken?: string; token?: string; refreshToken?: string; user?: { id: string } };
  const token = (d?.accessToken ?? d?.token) as string;
  const refreshToken = d?.refreshToken;
  const user = d?.user;
  expect(token).toBeTruthy();

  await page.goto(WEB);
  const userId = user?.id ?? "";
  await page.evaluate(
    ([t, rt, u, uid]) => {
      localStorage.setItem("voicenote:accessToken", t);
      if (rt) localStorage.setItem("voicenote:refreshToken", rt);
      if (u) localStorage.setItem("voicenote:user", u);
      sessionStorage.setItem("voicenote:sessionAlive", "1");
      if (uid) {
        localStorage.setItem(`v2note:onboarded:${uid}`, "true");
        localStorage.setItem(`v2note:guide-done:${uid}`, "true");
        localStorage.setItem("v2note:onboarded", "true");
      }
    },
    [token, refreshToken ?? "", user ? JSON.stringify(user) : "", userId] as string[],
  );
  return token;
}

async function dismissOverlaysIfAny(page: Page) {
  const hint = page.getByText(/点击任意位置继续|点击任意位置完成/);
  if (await hint.isVisible({ timeout: 1500 }).catch(() => false)) {
    await page.mouse.click(195, 400);
    await waitForIdle(page, 500);
  }
  const goodNight = page.locator('button:has-text("晚安")').first();
  if (await goodNight.isVisible({ timeout: 1500 }).catch(() => false)) {
    await goodNight.click();
    await waitForIdle(page, 500);
  }
}

/** 拦截所有发往 gateway 的 HTTP 请求并 abort，模拟 HTTP base 不可达。WS 不受影响。 */
async function blockGatewayHttp(page: Page) {
  await page.route(`${GW}/**`, (route) => {
    const req = route.request();
    if (req.resourceType() === "websocket") return route.continue();
    return route.abort("connectionfailed");
  });
}

async function unblockGatewayHttp(page: Page) {
  await page.unroute(`${GW}/**`).catch(() => {});
}

test.describe.serial("regression: fix-gateway-url-mismatch", () => {
  let page: Page;
  let context: BrowserContext;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    page = await context.newPage();
    await registerAndLogin(page);
  });

  test.afterAll(async () => {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  });

  test("行为 1: 端点正常时无告警 banner", async () => {
    await unblockGatewayHttp(page);
    await page.goto(WEB);
    await waitForIdle(page, 2000);
    await dismissOverlaysIfAny(page);

    // 停留 5 秒，确认无 banner
    await page.waitForTimeout(5000);
    const banner = page.locator('[data-testid="gateway-unreachable-banner"]');
    await expect(banner).toHaveCount(0);
  });

  test("行为 2: 端点错配时显示告警 + 录音保留本地", async () => {
    await blockGatewayHttp(page);
    await page.goto(WEB);
    await waitForIdle(page, 1500);
    await dismissOverlaysIfAny(page);

    // 1) banner 应在 3 秒内出现
    const banner = page.locator('[data-testid="gateway-unreachable-banner"]');
    await expect(banner).toBeVisible({ timeout: 5000 });
    await expect(banner).toContainText("同步通道异常");

    // 2) 录音落地 → 时间线出现「同步中」占位卡片
    // 注：录音 UI 触发依赖 microphone 权限和 FAB，此处用 captureStore API 模拟一次手动入队
    await page.evaluate(async () => {
      const mod: { captureStore: { create: (input: Record<string, unknown>) => Promise<unknown> } } =
        await import("/shared/lib/capture-store.ts" as string).catch(async () => {
          // 生产构建路径不同，回退用全局
          return (window as unknown as { __captureStore?: typeof mod.captureStore }).__captureStore
            ? { captureStore: (window as unknown as { __captureStore: typeof mod.captureStore }).__captureStore }
            : { captureStore: null as unknown as typeof mod.captureStore };
        });
      if (!mod.captureStore) return;
      await mod.captureStore.create({
        kind: "diary",
        text: "regression: gateway-url banner test",
        audioLocalId: null,
        sourceContext: "manual",
        forceCommand: false,
        notebook: null,
        userId: null,
        guestBatchId: null,
        audioBlob: null,
      });
    });

    // 时间线上应有占位卡片含「同步中」指示器
    const syncingDot = page.locator('[data-testid="capture-syncing-indicator"]').first();
    await expect(syncingDot).toBeVisible({ timeout: 5000 });

    // 3) 重启 App 后占位仍在
    await page.reload();
    await waitForIdle(page, 1500);
    await dismissOverlaysIfAny(page);
    await expect(banner).toBeVisible({ timeout: 5000 });
    await expect(syncingDot).toBeVisible({ timeout: 5000 });
  });

  test("行为 3: 点击「重试」按钮 — 检查中态 + 根据结果保持/消失", async () => {
    // 沿用行为 2 的 blocked 状态
    const banner = page.locator('[data-testid="gateway-unreachable-banner"]');
    await expect(banner).toBeVisible();

    const retryBtn = banner.locator('button:has-text("重试")');
    await retryBtn.click();

    // 短暂的检查中态
    await expect(banner.locator('text="检查中"').first()).toBeVisible({ timeout: 1000 });

    // 仍 blocked → banner 保持
    await page.waitForTimeout(3500);
    await expect(banner).toBeVisible();

    // 解封 → 再点重试 → banner 消失
    await unblockGatewayHttp(page);
    await retryBtn.click();
    await expect(banner).toBeHidden({ timeout: 5000 });
  });

  test("行为 4: 自动恢复 — sync-orchestrator 推送成功后 banner 自动消失", async () => {
    // 重置：再次 block，触发 banner
    await blockGatewayHttp(page);
    await page.goto(WEB);
    await waitForIdle(page, 1500);
    await dismissOverlaysIfAny(page);

    const banner = page.locator('[data-testid="gateway-unreachable-banner"]');
    await expect(banner).toBeVisible({ timeout: 5000 });

    // 解封 HTTP（但不点重试按钮）
    await unblockGatewayHttp(page);

    // 用 captureStore 制造一条 capture 触发 sync-orchestrator
    await page.evaluate(async () => {
      const w = window as unknown as {
        __captureStore?: { create: (input: Record<string, unknown>) => Promise<unknown> };
        __syncOrchestrator?: { trigger: () => void };
      };
      if (w.__captureStore) {
        await w.__captureStore.create({
          kind: "diary",
          text: "regression: gateway-url auto-recovery",
          audioLocalId: null,
          sourceContext: "manual",
          forceCommand: false,
          notebook: null,
          userId: null,
          guestBatchId: null,
          audioBlob: null,
        });
      }
      if (w.__syncOrchestrator) w.__syncOrchestrator.trigger();
    });

    // banner 应在 sync 成功后 5 秒内自动消失，无需点击
    await expect(banner).toBeHidden({ timeout: 10000 });
  });
});
