/**
 * E2E: fix-gateway-url-mismatch
 *
 * 验收行为：
 *   1. 端点正常时无告警 banner，录音正常成为日记
 *   2. HTTP base 不可达 → banner 显示 + 录音落地为「同步中」占位，重启仍在
 *   3. 用户点 banner「重试」按钮 → 检查中态 → 根据结果保持/消失
 *   4. 通道自动恢复 → 后台 sync 成功后 banner 自动消失（不需要点重试）
 *   5. 告警显示时顶栏可正常操作（场景 1.6：banner 不遮挡待办 tab / AI 聊天 / 侧边栏）
 *   6. 探针误报后数据请求成功即自愈（场景 1.7：/health 坏 + 数据接口好 → banner 自动消失；
 *      数据接口再次连续失败 → banner 重新出现）
 *
 * 测试策略：
 *   - 用 playwright route 拦截 `/health` 与 `/api/v1/records` 模拟 HTTP 不可达 / 可达
 *   - WS 不拦截（沿用真实连接，与 bug 现场一致：WS 通 + HTTP 异常）
 *   - 行为 6 精确复刻 2026-07-03 事故现场：nginx /health 误配（探针失败）但 /api/v1/* 正常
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
    ([t, rt, u, uid, gwHttp]) => {
      localStorage.setItem("voicenote:accessToken", t);
      if (rt) localStorage.setItem("voicenote:refreshToken", rt);
      if (u) localStorage.setItem("voicenote:user", u);
      sessionStorage.setItem("voicenote:sessionAlive", "1");
      if (uid) {
        localStorage.setItem(`v2note:onboarded:${uid}`, "true");
        localStorage.setItem(`v2note:guide-done:${uid}`, "true");
        localStorage.setItem("v2note:onboarded", "true");
      }
      // 强制前端网关指向本地（覆盖 .env.local 可能配置的生产地址），
      // 否则探针/数据请求打到生产环境，playwright 对 localhost 的路由拦截失效
      localStorage.setItem("voicenote:gatewayHttpUrl", gwHttp);
      localStorage.setItem(
        "voicenote:gatewayUrl",
        gwHttp.replace(/^http/, "ws"),
      );
    },
    [
      token,
      refreshToken ?? "",
      user ? JSON.stringify(user) : "",
      userId,
      GW,
    ] as string[],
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
  // 今日简报弹窗（fixed inset-0 覆盖层，HTTP 被封时显示"加载失败"）
  // docs/e2e-patterns.md Step 4：登录后可能自动弹出，必须关闭否则拦截点击
  const closeBriefing = page.getByRole("button", { name: "关闭今日简报" }).first();
  if (await closeBriefing.isVisible({ timeout: 1500 }).catch(() => false)) {
    await closeBriefing.click();
    await waitForIdle(page, 500);
  }
  const startToday = page.locator('button:has-text("开始今天")').first();
  if (await startToday.isVisible({ timeout: 1000 }).catch(() => false)) {
    await startToday.click();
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

  test("行为 5: 告警显示时顶栏可正常操作（场景 1.6）", async () => {
    // 全部 HTTP 封锁 → banner 稳定显示（无 heal 信号）
    await blockGatewayHttp(page);
    await page.goto(WEB);
    await waitForIdle(page, 1500);
    await dismissOverlaysIfAny(page);

    const banner = page.locator('[data-testid="gateway-unreachable-banner"]');
    await expect(banner).toBeVisible({ timeout: 5000 });

    // 1) 点击顶栏「待办」tab → 视图切换（banner 不得拦截点击）
    //    不做任何 banner 移除/强制点击 hack —— 这正是被测行为
    const todoTab = page.getByRole("tab", { name: "待办" });
    await todoTab.click({ timeout: 5000 });
    await expect(todoTab).toHaveAttribute("aria-selected", "true");
    // 待办视图已响应切换：HTTP 全封锁下渲染错误/重试态或时段分组（有缓存时）——
    // 断言"视图切换成功"而非数据内容（数据加载与本场景的 Given 冲突）
    await expect(
      page.getByText(/上午|随时|Failed to fetch|重试/).first(),
    ).toBeVisible({ timeout: 5000 });

    // 2) 点击「AI 聊天」按钮 → 聊天界面打开
    await page.getByRole("button", { name: "AI 聊天" }).click({ timeout: 5000 });
    await expect(page.getByText("路路").first()).toBeVisible({ timeout: 5000 });
    // 返回主界面
    const backBtn = page.getByRole("button", { name: "返回" }).first();
    if (await backBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
      await backBtn.click();
      await waitForIdle(page, 500);
    }

    // 3) 点击侧边栏按钮 → 侧边栏展开
    await page.getByRole("button", { name: "打开侧边栏" }).click({ timeout: 5000 });
    await expect(page.getByRole("button", { name: "退出登录" })).toBeVisible({ timeout: 5000 });
    await page.keyboard.press("Escape");

    // 全程 banner 保持显示（条幅与顶栏各占空间，互不遮挡）
    await expect(banner).toBeVisible();
    await unblockGatewayHttp(page);
  });

  test("行为 6: 探针误报后数据请求成功即自愈（场景 1.7）", async () => {
    // Phase A — 复刻事故现场前半：/health 与数据接口全部不可达 → banner 出现
    await page.route(`${GW}/health`, (route) => route.abort("connectionfailed"));
    await page.route(`${GW}/api/**`, (route) => route.abort("connectionfailed"));
    await page.goto(WEB);
    await waitForIdle(page, 1500);
    await dismissOverlaysIfAny(page);

    const banner = page.locator('[data-testid="gateway-unreachable-banner"]');
    await expect(banner).toBeVisible({ timeout: 5000 });

    // Phase B — 复刻事故现场后半：数据接口恢复，/health 仍不可达（nginx 误配场景）
    await page.unroute(`${GW}/api/**`).catch(() => {});

    // 用户触发数据加载：切到待办 tab，视图处于错误态时点主区域「重试」重新拉数据
    //（注意 scope 到 main，不能点 banner 上的「重试」——那是探针按钮，/health 仍是坏的）
    await page.getByRole("tab", { name: "待办" }).click({ timeout: 5000 });
    const mainRetry = page.locator("main").getByRole("button", { name: "重试" }).first();
    if (await mainRetry.isVisible({ timeout: 2000 }).catch(() => false)) {
      await mainRetry.click();
    }

    // 数据请求成功 → 自愈 → banner 自动消失（无须点 banner 重试，/health 依旧是坏的）
    await expect(banner).toBeHidden({ timeout: 10000 });

    // Phase C — 数据接口再次全部中断，连续 2 次网络类失败 → banner 重新出现。
    // 用「搜索」触发失败请求：必发网络请求且无缓存（切 tab 会命中已加载数据，不发请求）
    await page.route(`${GW}/api/**`, (route) => route.abort("connectionfailed"));

    await page.getByRole("button", { name: "搜索" }).click({ timeout: 5000 });
    const searchInput = page
      .locator('input[type="text"], input[type="search"]')
      .first();
    await searchInput.fill("自愈测试一");
    await searchInput.press("Enter");
    await waitForIdle(page, 800);
    await searchInput.fill("自愈测试二");
    await searchInput.press("Enter");
    await waitForIdle(page, 800);
    // 关闭搜索浮层再断言 banner
    await page.keyboard.press("Escape");
    await waitForIdle(page, 500);

    await expect(banner).toBeVisible({ timeout: 10000 });

    // 清理路由拦截，恢复环境
    await page.unroute(`${GW}/health`).catch(() => {});
    await page.unroute(`${GW}/api/**`).catch(() => {});
  });
});
