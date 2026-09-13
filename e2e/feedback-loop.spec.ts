/**
 * E2E 验收测试：反馈闭环 — 用户问题从提出到确认关闭
 *
 * 覆盖 spec: specs/feedback-loop.md「验收行为」
 *
 * 验收行为：
 *   1. 提交反馈后进度可见（感谢提示 + 我的反馈列表显示「已收到」）
 *   2. 修复发版 → 回访通知 → 用户点「已解决」→ 状态「已关闭」
 *   3. 用户点「未解决」+ 补充说明 → 状态回到「处理中」
 *
 * 涉及的用户可见契约（实现须满足）：
 *   - 反馈抽屉内有「我的反馈」入口，点击后展示当前用户的反馈列表
 *   - 列表条目显示：标题/描述摘要 + 状态文案（已收到/处理中/已修复待确认/已关闭…）
 *   - 「已修复待确认」条目上有「已解决」「未解决」按钮；「未解决」可补充说明
 *
 * 测试环境约定（spec「验收行为」章节）：
 *   - gateway 注入固定 GITHUB_WEBHOOK_SECRET（默认 e2e-webhook-secret）
 *   - gateway 注入固定 INTERNAL_API_TOKEN（默认 e2e-internal-token）
 *   - webhook 请求带 X-Hub-Signature-256: sha256=<HMAC(rawBody, secret)>
 *
 * 前置条件：
 *   - pnpm dev（前端 localhost:3000）
 *   - cd gateway && pnpm dev（后端 localhost:3001）
 *
 * 运行：npx playwright test e2e/feedback-loop.spec.ts --reporter=list
 */
import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { createHmac } from "crypto";

const WEB = process.env.WEB_URL ?? "http://localhost:3000";
const GW = process.env.GW_URL ?? "http://localhost:3001";
const WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET ?? "e2e-webhook-secret";
const INTERNAL_TOKEN = process.env.INTERNAL_API_TOKEN ?? "e2e-internal-token";

test.use({
  viewport: { width: 390, height: 844 },
  channel: "chrome",
});

const phone = `139${Date.now().toString().slice(-8)}`;
const password = "test123456";

const FEEDBACK_1 = "待办页面的下拉刷新经常卡住不动";
const FEEDBACK_2 = "时间线偶尔重复显示同一条日记";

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

/**
 * 关闭冷启动遮罩（docs/e2e-patterns.md 方式 B）：
 * first-run 提示 + 「每日回顾」弹窗（fixed inset-0 z-50，会拦截侧边栏点击）。
 * 每步短 timeout + catch，元素不在就跳过，不阻塞。
 */
async function dismissOverlays(page: Page) {
  // first-run 遮罩
  const hint = page.getByText(/点击任意位置继续|点击任意位置完成/);
  if (await hint.isVisible({ timeout: 1500 }).catch(() => false)) {
    await page.mouse.click(195, 400);
    await waitForIdle(page, 500);
  }
  // 每日回顾弹窗（「晚安」按钮 / × 关闭）
  const dailyReview = page.locator('button:has-text("晚安")').first();
  if (await dailyReview.isVisible({ timeout: 2000 }).catch(() => false)) {
    await dailyReview.click();
    await waitForIdle(page, 500);
  }
  const closeX = page.locator('[class*="fixed inset-0"] button:has-text("×")').first();
  if (await closeX.isVisible({ timeout: 500 }).catch(() => false)) {
    await closeX.click();
    await waitForIdle(page, 500);
  }
}

/** GitHub webhook 签名（与 spec 接口约定一致） */
function signWebhook(rawBody: string): string {
  return "sha256=" + createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex");
}

async function postWebhook(payload: any) {
  const rawBody = JSON.stringify(payload);
  const res = await fetch(`${GW}/api/v1/webhooks/github`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": signWebhook(rawBody),
      // GitHub 真实投递必带事件类型头；handler 对非 issues 事件直接 ignored，缺失则状态不回流
      "X-GitHub-Event": "issues",
    },
    body: rawBody,
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

test.describe.serial("feedback-loop — 反馈闭环", () => {
  let context: BrowserContext;
  let page: Page;
  let token: string;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    page = await context.newPage();
  });

  test.afterAll(async () => { await context.close(); });

  /** 打开设置中的反馈抽屉并提交一条反馈，然后进入「我的反馈」列表 */
  async function submitFeedback(description: string) {
    await page.goto(WEB);
    await waitForIdle(page, 1500);
    await dismissOverlays(page);

    // 头像 → 侧边栏 → 设置 → 意见反馈
    await page.locator('button[aria-label="打开侧边栏"]').click();
    await waitForIdle(page, 500);
    await page.locator('button:has-text("设置")').first().click();
    await waitForIdle(page, 1000);
    await page.locator('button:has-text("意见反馈"), [role="button"]:has-text("意见反馈")').first().click();
    await waitForIdle(page, 500);

    // 填写描述并提交（精确匹配抽屉内的「提交反馈」按钮，避免误中设置页入口行）
    await page.locator("textarea").first().fill(description);
    await page.getByRole("button", { name: "提交反馈", exact: true }).click();

    // 提交成功提示
    await expect(page.getByText(/感谢反馈/).first()).toBeVisible({ timeout: 15000 });

    // 提交成功后抽屉自动关闭（既有行为）→ 重新走入口路径进入「我的反馈」
    await openMyFeedback();
  }

  /** 重新进入「我的反馈」列表（不重新提交） */
  async function openMyFeedback() {
    await page.reload();
    await waitForIdle(page, 1500);
    await dismissOverlays(page);
    await page.locator('button[aria-label="打开侧边栏"]').click();
    await waitForIdle(page, 500);
    await page.locator('button:has-text("设置")').first().click();
    await waitForIdle(page, 1000);
    await page.locator('button:has-text("意见反馈"), [role="button"]:has-text("意见反馈")').first().click();
    await waitForIdle(page, 500);
    await page.locator('button:has-text("我的反馈")').first().click();
    await waitForIdle(page, 1500);
  }

  /** 行为 1 + 行为 2/3 公共前置：注册登录 + token 注入 */
  test("Step 1: 注册登录 + token 注入", async () => {
    await gw("POST", "/api/v1/auth/register", { phone, password });
    const { data } = await gw("POST", "/api/v1/auth/login", { phone, password });
    token = (data?.accessToken ?? data?.token) as string;
    const refreshToken = data?.refreshToken as string;
    const user = data?.user;
    expect(token).toBeTruthy();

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

  test("Step 2 (行为 1): 提交反馈 → 我的反馈列表显示「已收到」", async () => {
    await submitFeedback(FEEDBACK_1);

    // 列表出现「已收到」状态条目（新用户仅此一条反馈，状态文案唯一锚定刚提交的条目）。
    // 不按描述文案断言：异步分诊可能在断言前用 AI 标题替换列表中的描述（渲染为 title ?? description）。
    await expect(page.getByText("已收到").first()).toBeVisible({ timeout: 10000 });
  });

  test("Step 3 (行为 2): issue 关闭 + 发版登记 → 回访通知 + 状态「已修复待确认」", async () => {
    // 取刚提交的反馈 id，补关联 issue number（模拟 GitHub 建单完成）
    const mine = await gw("GET", "/api/v1/feedback/mine", undefined, {
      Authorization: `Bearer ${token}`,
    });
    expect(mine.status).toBe(200);
    const mineList = Array.isArray(mine.data) ? mine.data : (mine.data as any)?.items ?? [];
    const item = mineList.find((f: any) => f.description === FEEDBACK_1);
    expect(item).toBeTruthy();

    const link = await gw(
      "POST",
      `/api/v1/internal/feedback/${item.id}/link-issue`,
      { issue: 424201 },
      { Authorization: `Bearer ${INTERNAL_TOKEN}` },
    );
    expect(link.status).toBe(200);

    // GitHub Issue 以 completed 原因关闭
    const hook = await postWebhook({
      action: "closed",
      issue: { number: 424201, state_reason: "completed" },
    });
    expect(hook.status).toBe(200);

    // 新版本发布登记
    const release = await gw(
      "POST",
      "/api/v1/internal/release",
      { version: "v9.9.9-e2e" },
      { Authorization: `Bearer ${INTERNAL_TOKEN}` },
    );
    expect(release.status).toBe(200);

    // 回访通知已产生
    const notifs = await gw("GET", "/api/v1/notifications", undefined, {
      Authorization: `Bearer ${token}`,
    });
    expect(notifs.status).toBe(200);
    const list = Array.isArray(notifs.data)
      ? notifs.data
      : (notifs.data as any)?.notifications ?? (notifs.data as any)?.items ?? [];
    expect(
      list.some((n: any) => typeof n.title === "string" && n.title.includes("修复")),
    ).toBeTruthy();

    // 用户视角：列表状态变为「已修复待确认」
    await openMyFeedback();
    await expect(page.getByText("已修复待确认").first()).toBeVisible();
  });

  test("Step 4 (行为 2): 用户点「已解决」→ 状态「已关闭」", async () => {
    // Step 3 末尾已停留在「我的反馈」列表，唯一条目处于「已修复待确认」→ 有「已解决」按钮。
    // 不按描述文案断言：异步分诊可能已用 AI 标题替换列表中的描述（渲染为 title ?? description）。
    await expect(page.locator('button:has-text("已解决")').first()).toBeVisible();

    await page.locator('button:has-text("已解决")').first().click();
    await waitForIdle(page, 1500);

    await expect(page.getByText("已关闭").first()).toBeVisible();
    // 操作按钮不再出现
    await expect(page.locator('button:has-text("已解决")')).toHaveCount(0);
  });

  test("Step 5 (行为 3): 第二条反馈走「未解决」→ 状态回到「处理中」", async () => {
    // 再提交一条反馈
    await submitFeedback(FEEDBACK_2);
    // 第二条以「已收到」出现（FEEDBACK_1 此时为「已关闭」，状态文案唯一锚定新条目；
    // 不依赖描述文案：异步分诊可能已用 AI 标题替换列表中的描述）
    await expect(page.getByText("已收到").first()).toBeVisible();

    // 补关联 + issue 关闭 + 发版登记（版本递增避免幂等去重影响）
    const mine = await gw("GET", "/api/v1/feedback/mine", undefined, {
      Authorization: `Bearer ${token}`,
    });
    const mineList = Array.isArray(mine.data) ? mine.data : (mine.data as any)?.items ?? [];
    const item = mineList.find((f: any) => f.description === FEEDBACK_2);
    expect(item).toBeTruthy();
    await gw(
      "POST",
      `/api/v1/internal/feedback/${item.id}/link-issue`,
      { issue: 424202 },
      { Authorization: `Bearer ${INTERNAL_TOKEN}` },
    );
    await postWebhook({
      action: "closed",
      issue: { number: 424202, state_reason: "completed" },
    });
    await gw(
      "POST",
      "/api/v1/internal/release",
      { version: "v9.9.10-e2e" },
      { Authorization: `Bearer ${INTERNAL_TOKEN}` },
    );

    // 回到列表确认待确认状态
    await openMyFeedback();

    // 点「未解决」并补充说明
    await page.locator('button:has-text("未解决")').first().click();
    await waitForIdle(page, 500);
    const noteInput = page.locator('textarea, input[placeholder*="补充"], input[placeholder*="说明"]').first();
    if (await noteInput.isVisible({ timeout: 2000 }).catch(() => false)) {
      await noteInput.fill("问题依然存在");
      await page.getByRole("button", { name: "提交", exact: true }).first().click();
      await waitForIdle(page, 1000);
    }

    // 状态回到「处理中」（不按描述文案断言：分诊可能已用 AI 标题替换描述）
    await expect(page.getByText("处理中").first()).toBeVisible();
  });
});
