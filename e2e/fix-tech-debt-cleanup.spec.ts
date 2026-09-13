/**
 * E2E: fix-tech-debt-cleanup（仅模块 1 — PC 时间线「未整理」入口）
 *
 * 验收 specs/fix-tech-debt-cleanup.md「行为 1」：
 *   PC /timeline 左侧导航新增常驻「未整理」入口，点击后请求 wiki_page_id=__inbox__，
 *   只显示未关联任何 wiki page 的已完成 record；点「全部」恢复。
 *
 * 关注点是「时间线导航」，登录只是前置 → 用方式 B（Gateway 注册 + token 注入）。
 * 时间线是 PC 页面，使用桌面视口。
 * 用共享 page/context（beforeAll），确保 token 注入在多个 test 间保持。
 *
 * 模块 2（structure-panel 删除）与模块 3（gateway 测试基建）无用户可见行为，
 * 豁免 E2E（理由见 spec「验收行为」章节）。
 */
import { test, expect, type Page, type BrowserContext } from "@playwright/test";

const WEB = process.env.WEB_URL ?? "http://localhost:3000";
const GW = process.env.GW_URL ?? "http://localhost:3001";

const phone = `139${Date.now().toString().slice(-8)}`;
const password = "test123456";

const INBOX_CONTENT = "未整理入口回归测试日记";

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

test.describe.serial("fix-tech-debt-cleanup — PC 时间线未整理入口", () => {
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
  });

  test.afterAll(async () => { await context.close(); });

  test("Step 1: 注册登录 + 注入 token + 造一条未归类日记", async () => {
    await gw("POST", "/api/v1/auth/register", { phone, password });
    const { data } = await gw("POST", "/api/v1/auth/login", { phone, password });
    const token = (data?.accessToken ?? data?.token) as string;
    const refreshToken = data?.refreshToken as string;
    const user = data?.user;
    expect(token).toBeTruthy();

    // useAi:false → 不走 AI 归类管线，record 不关联任何 wiki page → 属于「未整理」
    // 注意必须用 /records/manual：POST /records 的 body 不含 content 且 status 默认 'uploading'，
    // 会被 __inbox__ 查询的 status='completed' 条件过滤掉
    const created = await gw(
      "POST",
      "/api/v1/records/manual",
      { content: INBOX_CONTENT, useAi: false },
      { Authorization: `Bearer ${token}` },
    );
    expect([200, 201]).toContain(created.status);

    // 完整 token 注入（accessToken + refreshToken + user + sessionAlive + onboarded）
    await page.goto(WEB);
    const userId = user?.id as string;
    await page.evaluate(([t, rt, u, uid]) => {
      localStorage.setItem("voicenote:accessToken", t);
      if (rt) localStorage.setItem("voicenote:refreshToken", rt);
      if (u) localStorage.setItem("voicenote:user", u);
      sessionStorage.setItem("voicenote:sessionAlive", "1");
      if (uid) {
        localStorage.setItem(`v2note:onboarded:${uid}`, "true");
        localStorage.setItem("v2note:onboarded", "true");
      }
    }, [token, refreshToken, user ? JSON.stringify(user) : "", userId ?? ""] as string[]);
  });

  test("Step 2: 点「未整理」→ 只显示未归类日记且按钮选中", async () => {
    await page.goto(`${WEB}/timeline`);
    await waitForIdle(page, 1500);

    const inboxBtn = page.locator("aside button", { hasText: "未整理" }).first();
    await expect(inboxBtn).toBeVisible();
    await inboxBtn.click();
    await waitForIdle(page);

    // 未归类日记出现在日记流中
    await expect(page.locator("main").getByText(INBOX_CONTENT).first()).toBeVisible();
    // 按钮呈选中高亮态（与其他导航按钮一致的 bg-cream 选中样式）
    await expect(inboxBtn).toHaveClass(/bg-cream/);
  });

  test("Step 3: 点「全部」→ 恢复显示全部日记", async () => {
    const allBtn = page.locator("aside button", { hasText: "全部" }).first();
    await allBtn.click();
    await waitForIdle(page);

    await expect(page.locator("main").getByText(INBOX_CONTENT).first()).toBeVisible();
    await expect(allBtn).toHaveClass(/bg-cream/);
  });
});
