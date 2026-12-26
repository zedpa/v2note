import { test, expect, type Page } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";

// Opt in only with the isolated local gateway. Do not reuse credentials or production URLs.
const web = "http://127.0.0.1:3347";
test.skip(process.env.RUN_LOCAL_SYNC !== "1", "本机隔离网关联调专用");
test.use({ channel: "chrome", trace: "off", video: "off", screenshot: "off" });
test.describe.configure({ timeout: 45000, retries: 0 });

async function request(path: string, token?: string, data?: object) {
  const res = await fetch(web + path, {
    redirect: "error",
    signal: AbortSignal.timeout(7000),
    method: data ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: data && JSON.stringify(data),
  });
  expect(res.ok, path + " HTTP " + res.status).toBe(true);
  return res.json();
}

async function openMobile(page: Page) {
  const probe = page.waitForResponse(web + "/health");
  await page.goto(web + "/mobile");
  const frame = page.frameLocator("iframe");
  expect((await probe).status()).toBe(200);
  await expect(frame.getByPlaceholder("手机号")).toBeVisible();
  await expect(frame.getByText("同步通道异常")).toHaveCount(0);
  return frame;
}

test("regression: fix-gateway-url-mismatch 本机网关跨窗口同步与重复投递", async ({ page, browser }) => {
  const health = await request("/health");
  expect(health.status).toBe("ok");
  const phone = "139" + String(Date.now()).slice(-8);
  const password = randomBytes(16).toString("hex");
  const user = await request("/api/v1/auth/register", undefined, { phone, password });
  const body = "本机同步验收 " + randomUUID().slice(0, 8);
  const original = { client_id: randomUUID(), content: body, useAi: true };
  const frame = await openMobile(page);
  const socketAuth = new Promise<void>(resolve => {
    page.on("websocket", ws => {
      if (new URL(ws.url()).origin !== web.replace("http:", "ws:")) return;
      ws.on("framereceived", ({ payload }) => {
        if (String(payload).includes('"auth.ok"')) resolve();
      });
    });
  });
  // Keep the real login path. This synthetic user has already seen the introductory overlays.
  await page.evaluate(id => {
    localStorage.setItem("v2note:onboarded:" + id, "true");
    localStorage.setItem("v2note:guide-done:" + id, "true");
    const date = new Date().toLocaleDateString("sv-SE");
    localStorage.setItem("v2note:morning_shown:" + date, "1");
    localStorage.setItem("v2note:evening_shown:" + date, "1");
  }, user.user.id);
  await frame.getByPlaceholder("手机号").fill(phone);
  await frame.getByPlaceholder("密码", { exact: true }).fill(password);
  await frame.getByRole("button", { name: "登录", exact: true }).click();
  await expect(frame.getByTestId("fab-button")).toBeVisible({ timeout: 10000 });
  await frame.getByTestId("fab-button").locator("button").click();
  const input = frame.getByPlaceholder(/写点什么/);
  const note = "浏览器录入 " + randomUUID().slice(0, 8);
  await input.fill(note);
  const write = page.waitForResponse(r => r.url() === web + "/api/v1/records/manual" && r.request().method() === "POST");
  await input.press("Enter");
  await frame.getByRole("button", { name: "允许云端处理", exact: true }).click();
  const response = await write;
  expect(response.status()).toBe(201);
  const written = await response.json();
  const first = await request("/api/v1/records/manual", user.accessToken, original);
  const retry = await request("/api/v1/records/manual", user.accessToken, original);
  expect(retry.id).toBe(first.id);
  const second = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const other = await second.newPage();
    await other.goto(web);
    const result = await other.evaluate(async ({ phone, password, recordId }) => {
      const login = await fetch("/api/v1/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, password }),
      });
      if (!login.ok) throw Error("Second login failed " + login.status);
      const headers = { Authorization: "Bearer " + (await login.json()).accessToken };
      const pulled = await fetch("/api/v1/sync/pull", { headers }).then(res => res.json());
      const detail = await fetch("/api/v1/records/" + recordId, { headers }).then(res => res.json());
      const rest = await fetch("/api/v1/sync/pull?cursor=" + encodeURIComponent(pulled.cursor), { headers }).then(res => res.json());
      return { ids: pulled.records.map((r: { id: string }) => r.id), saved: detail.transcript.text, status: detail.status, rest: rest.records.length };
    }, { phone, password, recordId: written.id });
    expect(result.saved).toBe(note);
    expect(result.status).toBe("completed");
    expect(result.ids.sort()).toEqual([written.id, first.id].sort());
    expect(result.rest).toBe(0);
  } finally { await second.close(); }
  await page.reload();
  await expect(frame.getByText(note, { exact: true }).first()).toBeVisible({ timeout: 8000 });
  await expect(frame.getByText("同步通道异常")).toHaveCount(0);
  await socketAuth;
});

test("本机账号隔离，非所属待办不可修改或删除，原任务保持完整", async () => {
  const register = () => request("/api/v1/auth/register", undefined, {
    phone: "139" + randomBytes(4).readUInt32LE().toString().padStart(8, "0").slice(-8),
    password: randomBytes(16).toString("hex"),
  });
  const a = await register();
  const b = await register();
  const text = "本地测试 " + randomUUID();
  const note = await request("/api/v1/records/manual", a.accessToken, {
    content: text, source_type: "material", useAi: false, created_at: "2025-01-01T00:00:00.000Z", client_id: randomUUID(),
  });
  const own = await request("/api/v1/records/" + note.id, a.accessToken);
  expect(own.transcript.text).toBe(text);
  expect(own.source_type).toBe("material");
  expect(own.metadata?.captured_at).toBe("2025-01-01T00:00:00.000Z");
  expect(own.created_at).not.toBe(own.metadata.captured_at);
  const other = await fetch(web + "/api/v1/records/" + note.id, {
    headers: { Authorization: "Bearer " + b.accessToken }, redirect: "error",
  });
  expect(other.status).toBe(404);
  const { id } = await request("/api/v1/todos", a.accessToken, { text });
  const write = (method: string, token: string) => fetch(web + "/api/v1/todos/" + id, {
    method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: method === "PATCH" ? JSON.stringify({ text: "更新后的测试标题" }) : undefined,
    redirect: "error", signal: AbortSignal.timeout(7000),
  });
  for (const method of ["PATCH", "DELETE"]) expect((await write(method, b.accessToken)).status).toBe(404);
  expect(await request("/api/v1/todos", a.accessToken)).toEqual([expect.objectContaining({ id, text })]);
  expect((await write("PATCH", a.accessToken)).status).toBe(200);
  expect(await request("/api/v1/todos", a.accessToken)).toEqual([expect.objectContaining({ id, text: "更新后的测试标题" })]);
  expect((await write("DELETE", a.accessToken)).status).toBe(200);
  expect(await request("/api/v1/todos", a.accessToken)).toEqual([]);
});

test("夜间首开可直接输入，搜索长记录读到末尾并返回同一结果", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.clock.setFixedTime(new Date("2026-12-22T23:00:00+08:00"));
  const phone = "139" + String(Date.now()).slice(-8);
  const password = randomBytes(16).toString("hex");
  const user = await request("/api/v1/auth/register", undefined, { phone, password });
  await page.goto(web);
  await page.getByPlaceholder("手机号").fill(phone);
  await page.getByPlaceholder("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByRole("button", { name: "跳过，直接开始" }).click();
  await page.getByRole("button", { name: "跳过", exact: true }).click();
  const fab = page.getByTestId("fab-button").locator("button");
  await expect(fab).toBeVisible();
  await fab.click();
  await expect(page.getByPlaceholder(/写点什么/)).toBeFocused();
  await expect(page.getByText("每日回顾", { exact: true })).toHaveCount(0);
  const keyword = "蓝色小鲸鱼";
  const content = keyword + "是今天的暗号。" + "顺路还书。".repeat(48) + "借书证在外套里。";
  const record = { content, client_id: randomUUID(), useAi: false };
  const [first, second] = await Promise.all([1, 2].map(() => request("/api/v1/records/manual", user.accessToken, record)));
  expect(second.id).toEqual(first.id);
  expect((await request("/api/v1/records/" + first.id, user.accessToken)).transcript.text).toBe(content);
  await page.reload();
  // 再次进入已有一条记录，夜间回顾可以正常出现。
  const evening = page.getByRole("button", { name: "晚安", exact: true });
  if (await evening.isVisible() || await evening.waitFor({ timeout: 2300 }).then(() => true, () => false)) {
    await evening.click();
  }
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  const search = page.getByPlaceholder(/搜索笔记/);
  await search.fill(keyword);
  await expect(page.getByText(/找到 1 条结果/)).toBeVisible();
  await page.getByText(new RegExp("^" + keyword)).last().click();
  const back = page.getByRole("button", { name: "返回搜索结果" });
  await expect(back).toBeVisible();
  await expect(page.getByText(content, { exact: true }).last()).toBeVisible();
  await back.click();
  await expect(search).toHaveValue(keyword);
  await expect(page.getByText(/找到 1 条结果/)).toBeVisible();
});

test("regression: fix-gateway-url-mismatch 桌面故障告警和重试恢复", async ({ page }) => {
  await page.route(web + "/health", route => route.fulfill({ status: 502 }));
  await page.goto(web);
  await expect(page).toHaveURL(web + "/write");
  await expect(page.getByText("同步通道异常")).toBeVisible();
  await page.unroute(web + "/health");
  const [health] = await Promise.all([
    page.waitForResponse(web + "/health", { timeout: 7000 }),
    page.getByRole("button", { name: "重试同步通道", exact: true }).click(),
  ]);
  expect(health.status()).toBe(200);
  await expect(page.getByText("同步通道异常")).toHaveCount(0);
});
