/**
 * E2E 验收测试：IM 平台网关 — 多平台消息接入与用户隔离
 *
 * 覆盖 spec: specs/im-gateway.md (Phase 1 MVP)
 *
 * 验收场景：
 *   1. 绑定码生成 → IM 侧验证 → 绑定建立
 *   2. 绑定后文字消息 → 创建 Record → App 时间线可见
 *   3. 命令式待办创建 /todo → App 待办列表可见
 *   4. 解除绑定后消息不再处理
 *   5. 未绑定用户消息 → 引导文案
 *   6. 绑定码过期 → 拒绝绑定
 *   7. 重复绑定防护 → 拒绝第二个用户
 *   8. 暴力破解防护 → 5 次失败后锁定
 *   9. 绑定状态查询 API
 *   10. 不支持的消息类型 → 提示
 *
 * 前置条件：
 *   - pnpm dev（前端 localhost:3000）
 *   - cd gateway && pnpm dev（后端 localhost:3001）
 *
 * 运行：npx playwright test e2e/im-gateway.spec.ts --reporter=list
 */
import { test, expect, type Page, type BrowserContext } from "@playwright/test";

const WEB = process.env.WEB_URL ?? "http://localhost:3000";
const GW = process.env.GW_URL ?? "http://localhost:3001";

test.use({
  viewport: { width: 390, height: 844 },
  channel: "chrome",
});

// ── 两个独立用户，验证隔离 ──
const phoneA = `139${Date.now().toString().slice(-8)}`;
const phoneB = `138${Date.now().toString().slice(-8)}`;
const password = "test123456";

// 模拟 Telegram 平台 UID
const telegramUidA = `tg_${Date.now()}_a`;
const telegramUidB = `tg_${Date.now()}_b`;
const telegramChatIdA = `chat_${Date.now()}_a`;
const telegramChatIdB = `chat_${Date.now()}_b`;

// ── Helpers ──

async function waitForIdle(page: Page, ms = 800) {
  await Promise.race([
    page.waitForLoadState("networkidle").catch(() => {}),
    page.waitForTimeout(3000),
  ]);
  await page.waitForTimeout(ms);
}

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

/** 注册用户并返回 token */
async function registerUser(phone: string): Promise<{ token: string; userId: string }> {
  await gw("POST", "/api/v1/auth/register", { phone, password });
  const { data } = await gw("POST", "/api/v1/auth/login", { phone, password });
  const token = (data?.accessToken ?? data?.token) as string;
  const userId = data?.user?.id as string;
  expect(token).toBeTruthy();
  return { token, userId };
}

function authHeaders(token: string) {
  return { Authorization: `Bearer ${token}` };
}

/** 模拟 Telegram Webhook 入站消息 */
async function simulateTelegramMessage(
  platformUid: string,
  chatId: string,
  text: string,
  messageType: string = "text",
) {
  return gw("POST", "/api/v1/im/webhook/telegram", {
    platformUid,
    chatId,
    chatType: "dm",
    text,
    messageType,
  });
}

async function registerAndLogin(page: Page, phone: string): Promise<string> {
  await gw("POST", "/api/v1/auth/register", { phone, password });
  const { data } = await gw("POST", "/api/v1/auth/login", { phone, password });
  const token = (data?.accessToken ?? data?.token) as string;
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
  await page.goto(WEB);
  await waitForIdle(page);

  // 关闭 first-run 遮罩
  const hint = page.getByText(/点击任意位置继续|点击任意位置完成/);
  if (await hint.isVisible({ timeout: 1500 }).catch(() => false)) {
    await page.mouse.click(195, 400);
    await waitForIdle(page, 500);
  }
  // 关闭每日回顾弹窗
  const dailyReview = page.locator('button:has-text("晚安")').first();
  if (await dailyReview.isVisible({ timeout: 2000 }).catch(() => false)) {
    await dailyReview.click();
    await waitForIdle(page, 500);
  }

  return token;
}

// ═════════════════════════════════════════════════════════
// Part 1: 绑定流程（纯 API 测试）
// ═════════════════════════════════════════════════════════

test.describe.serial("IM Gateway — 绑定流程", () => {
  let tokenA: string;
  let tokenB: string;
  let bindingCode: string;

  test("注册测试用户", async () => {
    const a = await registerUser(phoneA);
    tokenA = a.token;
    const b = await registerUser(phoneB);
    tokenB = b.token;
  });

  test("生成绑定码", async () => {
    const { status, data } = await gw(
      "POST",
      "/api/v1/im/binding/code",
      { platform: "telegram" },
      authHeaders(tokenA),
    );
    expect(status).toBe(200);
    expect(data.code).toBeTruthy();
    expect(data.code).toHaveLength(8);
    expect(data.expiresAt).toBeTruthy();
    bindingCode = data.code;
  });

  test("IM 侧发送绑定码 → 绑定成功", async () => {
    const { status, data } = await simulateTelegramMessage(
      telegramUidA,
      telegramChatIdA,
      bindingCode,
    );
    expect(status).toBe(200);
    expect(data.reply).toContain("绑定成功");
  });

  test("查询绑定状态 → Telegram 已绑定", async () => {
    const { status, data } = await gw(
      "GET",
      "/api/v1/im/bindings",
      undefined,
      authHeaders(tokenA),
    );
    expect(status).toBe(200);
    expect(data.bindings).toHaveLength(1);
    expect(data.bindings[0].platform).toBe("telegram");
    expect(data.bindings[0].platformUid).toBe(telegramUidA);
    expect(data.bindings[0].boundAt).toBeTruthy();
  });

  test("重复绑定防护 → 同一 Telegram 账号绑定第二个用户被拒绝", async () => {
    // 用户 B 生成绑定码
    const { data: codeData } = await gw(
      "POST",
      "/api/v1/im/binding/code",
      { platform: "telegram" },
      authHeaders(tokenB),
    );
    // 用同一个 Telegram UID 发送用户 B 的绑定码
    const { status, data } = await simulateTelegramMessage(
      telegramUidA,  // 同一个 Telegram 账号
      telegramChatIdA,
      codeData.code,
    );
    expect(status).toBe(200);
    expect(data.reply).toContain("已绑定");
  });

  test("解除绑定", async () => {
    const { status } = await gw(
      "DELETE",
      "/api/v1/im/bindings/telegram",
      undefined,
      authHeaders(tokenA),
    );
    expect(status).toBe(200);

    // 确认绑定列表为空
    const { data } = await gw(
      "GET",
      "/api/v1/im/bindings",
      undefined,
      authHeaders(tokenA),
    );
    expect(data.bindings).toHaveLength(0);
  });
});

// ═════════════════════════════════════════════════════════
// Part 2: 消息捕获（API + IM Webhook 模拟）
// ═════════════════════════════════════════════════════════

test.describe.serial("IM Gateway — 消息捕获", () => {
  let tokenA: string;
  let bindingCode: string;

  test("注册并绑定 Telegram", async () => {
    const a = await registerUser(phoneA + "1"); // 不同手机号
    tokenA = a.token;

    const { data: codeData } = await gw(
      "POST",
      "/api/v1/im/binding/code",
      { platform: "telegram" },
      authHeaders(tokenA),
    );
    bindingCode = codeData.code;

    const { data } = await simulateTelegramMessage(
      telegramUidA + "_cap",
      telegramChatIdA + "_cap",
      bindingCode,
    );
    expect(data.reply).toContain("绑定成功");
  });

  test("文字消息 → 创建 Record → 回复确认", async () => {
    const { status, data } = await simulateTelegramMessage(
      telegramUidA + "_cap",
      telegramChatIdA + "_cap",
      "刚读完《思考快与慢》，系统1的直觉判断太有意思了",
    );
    expect(status).toBe(200);
    expect(data.reply).toContain("已记录");
  });

  test("命令式待办 /todo → 创建待办 → 回复确认", async () => {
    const { status, data } = await simulateTelegramMessage(
      telegramUidA + "_cap",
      telegramChatIdA + "_cap",
      "/todo 周五前交报告",
    );
    expect(status).toBe(200);
    expect(data.reply).toContain("待办已创建");
    expect(data.reply).toContain("周五前交报告");
  });

  test("不支持的消息类型 → 提示", async () => {
    const { status, data } = await simulateTelegramMessage(
      telegramUidA + "_cap",
      telegramChatIdA + "_cap",
      "",
      "sticker",
    );
    expect(status).toBe(200);
    expect(data.reply).toContain("暂不支持");
  });
});

// ═════════════════════════════════════════════════════════
// Part 3: 未绑定用户 + 过期码
// ═════════════════════════════════════════════════════════

test.describe.serial("IM Gateway — 未绑定与异常", () => {
  test("未绑定用户发消息 → 引导绑定", async () => {
    const unknownUid = `tg_unknown_${Date.now()}`;
    const { status, data } = await simulateTelegramMessage(
      unknownUid,
      `chat_unknown_${Date.now()}`,
      "你好",
    );
    expect(status).toBe(200);
    expect(data.reply).toContain("绑定");
  });

  test("过期绑定码 → 拒绝", async () => {
    const { token } = await registerUser(`137${Date.now().toString().slice(-8)}`);
    const { data: codeData } = await gw(
      "POST",
      "/api/v1/im/binding/code",
      { platform: "telegram", _testExpiresInSeconds: 0 },  // 测试用：立即过期
      authHeaders(token),
    );

    // 等待过期
    await new Promise(r => setTimeout(r, 1500));

    const { status, data } = await simulateTelegramMessage(
      `tg_expired_${Date.now()}`,
      `chat_expired_${Date.now()}`,
      codeData.code,
    );
    expect(status).toBe(200);
    expect(data.reply).toContain("过期");
  });
});

// ═════════════════════════════════════════════════════════
// Part 4: 暴力破解防护
// ═════════════════════════════════════════════════════════

test.describe.serial("IM Gateway — 暴力破解防护", () => {
  test("同一 IM 账号 5 次错误绑定码后被锁定", async () => {
    const bruteUid = `tg_brute_${Date.now()}`;
    const bruteChatId = `chat_brute_${Date.now()}`;

    // 发送 5 次错误绑定码
    for (let i = 0; i < 5; i++) {
      await simulateTelegramMessage(bruteUid, bruteChatId, `WRONG${i}XX`);
    }

    // 第 6 次应该被锁定
    const { status, data } = await simulateTelegramMessage(
      bruteUid,
      bruteChatId,
      "WRONG5XX",
    );
    expect(status).toBe(200);
    expect(data.reply).toMatch(/锁定|稍后再试|too many/i);
  });
});

// ═════════════════════════════════════════════════════════
// Part 5: 解绑后消息不处理 + App 时间线可见
// ═════════════════════════════════════════════════════════

test.describe.serial("IM Gateway — 解绑后 + App 可见", () => {
  let page: Page;
  let context: BrowserContext;
  let tokenA: string;
  const capPhone = `136${Date.now().toString().slice(-8)}`;
  const capTgUid = `tg_unbind_${Date.now()}`;
  const capChatId = `chat_unbind_${Date.now()}`;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    page = await context.newPage();
  });

  test.afterAll(async () => { await page.close(); });

  test("注册登录并绑定 Telegram", async () => {
    tokenA = await registerAndLogin(page, capPhone);

    const { data: codeData } = await gw(
      "POST",
      "/api/v1/im/binding/code",
      { platform: "telegram" },
      authHeaders(tokenA),
    );
    const { data } = await simulateTelegramMessage(
      capTgUid,
      capChatId,
      codeData.code,
    );
    expect(data.reply).toContain("绑定成功");
  });

  test("发送消息后 App 时间线显示来源为 Telegram", async () => {
    const testMsg = `IM测试消息_${Date.now()}`;
    await simulateTelegramMessage(capTgUid, capChatId, testMsg);

    // 刷新 App 时间线
    await page.goto(`${WEB}/timeline`);
    await waitForIdle(page, 2000);

    // 验证消息在时间线中可见
    const messageInTimeline = page.locator(`text=${testMsg}`).first();
    await expect(messageInTimeline).toBeVisible({ timeout: 10000 });

    // 验证来源标记
    const sourceLabel = page.locator('text=/Telegram/i').first();
    await expect(sourceLabel).toBeVisible({ timeout: 5000 });
  });

  test("解绑后发送消息 → 不再记录", async () => {
    // 解绑
    await gw("DELETE", "/api/v1/im/bindings/telegram", undefined, authHeaders(tokenA));

    // 发送消息
    const { data } = await simulateTelegramMessage(capTgUid, capChatId, "解绑后的消息");
    // 应返回引导绑定文案
    expect(data.reply).toContain("绑定");
    expect(data.reply).not.toContain("已记录");
  });
});
