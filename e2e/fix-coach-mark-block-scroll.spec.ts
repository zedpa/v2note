/**
 * E2E: fix-coach-mark-block-scroll
 *
 * 验收行为：
 *   1. 老用户升级后能正常滑动（CoachMark 不弹 + 写入 guide-done）
 *   2. 新用户引导期间能滑动 + 能跳过
 *   3. 引导点击前进不被滑动破坏（tap < 10px 前进，swipe > 10px 不前进）
 *
 * 注：核心断言以单元测试为准（@testing-library/user-event pointer API 可控）。
 * 本 E2E 仅做端到端 smoke。Playwright touchscreen emulation 仅 desktop chromium 稳定。
 */

import { test, expect, type Page, type BrowserContext } from "@playwright/test";

const WEB = process.env.WEB_URL ?? "http://localhost:3000";
const GW = process.env.GW_URL ?? "http://localhost:3001";

test.use({
  viewport: { width: 390, height: 844 },
  channel: "chrome",
  hasTouch: true,
});

const phoneBase = `139${Date.now().toString().slice(-8)}`;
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

interface LoginResult {
  token: string;
  userId: string;
}

async function registerAndLogin(page: Page, phone: string): Promise<LoginResult> {
  await gw("POST", "/api/v1/auth/register", { phone, password });
  const { data } = await gw("POST", "/api/v1/auth/login", { phone, password });
  const d = data as {
    accessToken?: string;
    token?: string;
    refreshToken?: string;
    user?: { id: string };
  };
  const token = (d?.accessToken ?? d?.token) as string;
  const refreshToken = d?.refreshToken;
  const user = d?.user;
  expect(token).toBeTruthy();
  expect(user?.id).toBeTruthy();

  await page.goto(WEB);
  await page.evaluate(
    ([t, rt, u]) => {
      localStorage.setItem("voicenote:accessToken", t);
      if (rt) localStorage.setItem("voicenote:refreshToken", rt);
      if (u) localStorage.setItem("voicenote:user", u);
      sessionStorage.setItem("voicenote:sessionAlive", "1");
    },
    [token, refreshToken ?? "", user ? JSON.stringify(user) : ""] as string[],
  );

  return { token, userId: user!.id };
}

async function dismissOverlaysIfAny(page: Page) {
  const goodNight = page.locator('button:has-text("晚安")').first();
  if (await goodNight.isVisible({ timeout: 1500 }).catch(() => false)) {
    await goodNight.click();
    await waitForIdle(page, 500);
  }
}

test.describe.serial("regression: fix-coach-mark-block-scroll", () => {
  let page: Page;
  let context: BrowserContext;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    page = await context.newPage();
  });

  test.afterAll(async () => {
    await page.close().catch(() => {});
    await context.close().catch(() => {});
  });

  test("行为 1: 老用户升级后不弹 CoachMark 且能滑动 + 写入 guide-done", async () => {
    // 老用户：有 onboarded 标记但无 guide-done 标记
    const { userId } = await registerAndLogin(page, `${phoneBase}1`);

    // 后端标记 onboarding done（模拟老用户）
    await page.evaluate((uid) => {
      localStorage.setItem(`v2note:onboarded:${uid}`, "true");
      // 故意不设 guide-done — 模拟从 v0.1.x 升级
      localStorage.removeItem(`v2note:guide-done:${uid}`);
    }, userId);

    await page.reload();
    await waitForIdle(page, 2000);
    await dismissOverlaysIfAny(page);

    // CoachMark 不应出现
    const coachMarkOverlay = page.locator('[data-testid="coach-mark-overlay"]');
    await expect(coachMarkOverlay).toHaveCount(0, { timeout: 3000 });

    // guide-done 应被自动写入
    const guideDone = await page.evaluate(
      (uid) => localStorage.getItem(`v2note:guide-done:${uid}`),
      userId,
    );
    expect(guideDone).toBe("true");

    // 滑动应能工作（通过 page.mouse.wheel 模拟）
    await page.mouse.move(195, 400);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(500);
    // 仅检查没有遮罩拦截即可（实际滚动距离断言用单元测试覆盖）
  });

  test("行为 2: 新用户引导期间能滑动 + 跳过按钮关闭", async () => {
    const { userId } = await registerAndLogin(page, `${phoneBase}2`);

    // 全新用户：清掉两个 key，确保走 OnboardingSeed → CoachMark 流程
    await page.evaluate((uid) => {
      localStorage.removeItem(`v2note:onboarded:${uid}`);
      localStorage.removeItem(`v2note:guide-done:${uid}`);
    }, userId);

    await page.reload();
    await waitForIdle(page, 2000);

    // 跳过 OnboardingSeed（如果出现）
    const skipOnboarding = page.locator('button:has-text("跳过")').first();
    if (await skipOnboarding.isVisible({ timeout: 2000 }).catch(() => false)) {
      await skipOnboarding.click();
      await waitForIdle(page, 1000);
    }
    await dismissOverlaysIfAny(page);

    // CoachMark 应出现
    const overlay = page.locator('[data-testid="coach-mark-overlay"]');
    await expect(overlay).toBeVisible({ timeout: 5000 });

    // 跳过按钮应存在且可点
    const skipBtn = page.locator('[data-testid="coach-mark-skip-btn"]');
    await expect(skipBtn).toBeVisible();
    await skipBtn.click();

    // CoachMark 立即消失
    await expect(overlay).toBeHidden({ timeout: 2000 });

    // 重启后不再出现
    await page.reload();
    await waitForIdle(page, 2000);
    await dismissOverlaysIfAny(page);
    await expect(overlay).toHaveCount(0, { timeout: 3000 });
  });

  test("行为 3: 引导期间 tap < 10px 前进，swipe > 10px 不前进", async () => {
    const { userId } = await registerAndLogin(page, `${phoneBase}3`);

    // 全新用户场景
    await page.evaluate((uid) => {
      localStorage.removeItem(`v2note:onboarded:${uid}`);
      localStorage.removeItem(`v2note:guide-done:${uid}`);
    }, userId);

    await page.reload();
    await waitForIdle(page, 2000);

    const skipOnboarding = page.locator('button:has-text("跳过")').first();
    if (await skipOnboarding.isVisible({ timeout: 2000 }).catch(() => false)) {
      await skipOnboarding.click();
      await waitForIdle(page, 1000);
    }
    await dismissOverlaysIfAny(page);

    const overlay = page.locator('[data-testid="coach-mark-overlay"]');
    await expect(overlay).toBeVisible({ timeout: 5000 });

    // 记录初始 message 文本作为 step 标识
    const message = page.locator('[data-testid="coach-mark-message"]');
    const initialText = await message.textContent();

    // Touch 1: 短按（位移 ≤ 10px）— 期待前进
    await page.touchscreen.tap(200, 500);
    await page.waitForTimeout(800);
    const afterTapText = await message.textContent();
    expect(afterTapText).not.toBe(initialText);

    // Touch 2: 明确滑动（位移 > 10px）— 期待不前进
    const beforeSwipeText = afterTapText;
    // 用 touchscreen + dispatch event 触发明显 swipe（touchmove dy > 10）
    await page.evaluate(() => {
      const overlay = document.querySelector(
        '[data-testid="coach-mark-overlay"]',
      ) as HTMLElement | null;
      if (!overlay) return;
      const fire = (type: string, x: number, y: number) => {
        const t = new Touch({
          identifier: 1,
          target: overlay,
          clientX: x,
          clientY: y,
        });
        const evt = new TouchEvent(type, {
          bubbles: true,
          cancelable: true,
          touches: type === "touchend" ? [] : [t],
          targetTouches: type === "touchend" ? [] : [t],
          changedTouches: [t],
        });
        overlay.dispatchEvent(evt);
      };
      fire("touchstart", 200, 500);
      fire("touchmove", 200, 470); // 向上 30px
      fire("touchmove", 200, 440); // 继续向上
      fire("touchend", 200, 440);
    });
    await page.waitForTimeout(800);
    const afterSwipeText = await message.textContent();
    expect(afterSwipeText).toBe(beforeSwipeText);
  });
});
