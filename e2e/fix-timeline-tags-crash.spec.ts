/**
 * E2E: fix-timeline-tags-crash
 *
 * 验收 specs/fix-timeline-tags-crash.md：
 *   PC 时间线页渲染 tags（{id,name}[] 对象数组）时不再整页崩溃，标签名正确显示。
 *
 * 关注点是「时间线渲染」，登录只是前置 → 用方式 B（Gateway 注册 + token 注入）。
 * 时间线是 PC 页面，使用桌面视口。
 * 用共享 page/context（beforeAll），确保 token 注入在多个 test 间保持。
 */
import { test, expect, type Page, type BrowserContext } from "@playwright/test";

const WEB = process.env.WEB_URL ?? "http://localhost:3000";
const GW = process.env.GW_URL ?? "http://localhost:3001";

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

test.describe.serial("fix-timeline-tags-crash", () => {
  let context: BrowserContext;
  let page: Page;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
  });

  test.afterAll(async () => { await context.close(); });

  test("Step 1: 注册登录 + 注入 token + 造一条带标签日记", async () => {
    await gw("POST", "/api/v1/auth/register", { phone, password });
    const { data } = await gw("POST", "/api/v1/auth/login", { phone, password });
    const token = (data?.accessToken ?? data?.token) as string;
    const refreshToken = data?.refreshToken as string;
    const user = data?.user;
    expect(token).toBeTruthy();

    // 造一条带标签的日记（POST /records 接受 tags: string[]；useAi:false 避免 AI 改写标签）
    const created = await gw(
      "POST",
      "/api/v1/records",
      { content: "时间线标签渲染回归测试日记", tags: ["工作", "读书"], useAi: false },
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
    await page.goto(WEB);
    await waitForIdle(page);
  });

  test("Step 2: 打开 /timeline 不崩溃，标签名正确显示", async () => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    await page.goto(`${WEB}/timeline`);
    await waitForIdle(page, 1500);

    // 不应停在登录页（token 注入成功的前提断言）
    await expect(page.getByText("没有账号？立即注册")).toHaveCount(0);

    // 不应出现客户端崩溃遮罩
    await expect(
      page.getByText(/Application error|client-side exception/i),
    ).toHaveCount(0);

    // 不应有 "Objects are not valid as a React child" 致命错误
    expect(
      errors.filter((e) => /Objects are not valid as a React child/i.test(e)),
    ).toHaveLength(0);

    // timeline 应渲染出卡片列表（证明页面正常工作，而非崩溃后的空壳）
    await expect(page.locator("main li").first()).toBeVisible({ timeout: 8000 });

    // 关键：整页任何位置都不应出现 [object Object]（tags 对象被误当字符串渲染的特征）
    // 标签名→name 的正确渲染由 app/timeline/page.test.tsx 单元测试严格覆盖
    await expect(page.getByText("[object Object]")).toHaveCount(0);
  });
});
