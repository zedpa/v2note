import { test, expect, type Page, type Locator } from "@playwright/test";

const web = process.env.WEB_URL ?? "http://127.0.0.1:3347";
test.use({ channel: "chrome", hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, timezoneId: "Asia/Shanghai" });
test.describe.configure({ timeout: 20000 });

async function openList(page: Page, options: { future?: boolean; failPatch?: boolean } = {}) {
  const writes: { method: string; body: Record<string, unknown> | null }[] = [];
  const now = options.future ? "2026-12-25" : new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  if (options.future) await page.clock.setFixedTime(new Date("2026-12-22T08:00:00+08:00"));
  let todos = ["去图书馆还书", "整理会议笔记"].map((text, index) => ({
    id: "swipe-" + index, text, level: 0, status: "active", done: false, priority: 3,
    scheduled_start: now + (index ? "T09:15:00+08:00" : "T10:00:00+08:00"), created_at: new Date().toISOString(), estimated_minutes: 30,
  }));
  await page.routeWebSocket(/.*/, () => {});
  await page.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === "/api/v1/todos" && req.method() === "GET") return route.fulfill({ json: todos });
    if (url.pathname.startsWith("/api/v1/todos/") && ["PATCH","DELETE"].includes(req.method())) {
      const id = url.pathname.split("/").pop();
      const body = req.postDataJSON();
      writes.push({ method: req.method(), body });
      if (options.failPatch && req.method() === "PATCH") return route.fulfill({ status: 503, json: { error: "暂时离线" } });
      if (req.method() === "DELETE") todos = todos.filter(t => t.id !== id);
      else todos = todos.map(t => t.id === id ? { ...t, ...body } : t);
      return route.fulfill({ json: { ok: true } });
    }
    if (url.pathname.startsWith("/api/")) return route.fulfill({ json: [] });
    if (url.origin !== new URL(web).origin || req.method() !== "GET") return route.abort();
    return route.continue();
  });
  await page.addInitScript(() => {
    const user = { id: "swipe-example", displayName: "测试" };
    localStorage.setItem("voicenote:user", JSON.stringify(user));
    localStorage.setItem("voicenote:accessToken", "offline-test");
    sessionStorage.setItem("voicenote:sessionAlive", "1");
    localStorage.setItem("v2note:onboarded:" + user.id, "true");
    localStorage.setItem("v2note:guide-done:" + user.id, "true");
    for (const offset of [-1, 0]) {
      const day = new Date();
      day.setDate(day.getDate() + offset);
      const ymd = day.toLocaleDateString("sv-SE");
      for (const time of ["morning", "evening"]) localStorage.setItem("v2note:" + time + "_shown:" + ymd, "1");
    }
  });
  await page.goto(web);
  const tab = page.getByRole("tab", { name: "待办" });
  await tab.tap();
  if (options.future) await page.getByTestId("calendar-strip").getByText("25", { exact: true }).tap();
  const row = page.getByTestId("swipeable-task-item").filter({ hasText: "去图书馆还书" });
  await expect(row).toBeVisible();
  return { row, writes, tab };
}

async function slide(page: Page, row: Locator, dx: number, end = "touchEnd") {
  await row.scrollIntoViewIfNeeded();
  const rect = (await row.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const point = (distance: number) => [{ x: Math.round(rect.x + rect.width / 2) + distance, y: Math.round(rect.y + rect.height / 2) }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(0) });
  for (let i = 1; i <= 6; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(Math.round(dx * i / 6)) });
  }
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await cdp.send("Input.dispatchTouchEvent", { type: end as "touchEnd" | "touchCancel", touchPoints: [] });
  await cdp.detach();
}

test("周历左右滑仅切周，点待办正文打开编辑，不改变完成状态", async ({ page }) => {
  const { row, writes, tab } = await openList(page);
  const week = page.getByTestId("calendar-strip");
  const days = await week.innerText();
  await slide(page, week, -101);
  await expect.poll(() => week.innerText()).not.toBe(days);
  await expect(row).toHaveCount(0);
  await slide(page, week, 101);
  await expect.poll(() => week.innerText()).toBe(days);
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await row.getByText("去图书馆还书", { exact: true }).tap();
  await expect(page.getByTestId("todo-edit-sheet")).toBeVisible();
  expect(writes).toEqual([]);
});

test("日期列表右滑完成和撤销各写入一次，未切到日记", async ({ page }) => {
  const { row, writes, tab } = await openList(page);
  await slide(page, row, 52);
  await expect(row.getByTestId("task-checkbox").locator("svg")).toHaveCount(0);
  expect(writes).toEqual([]);
  await slide(page, row, 108);
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(row.getByTestId("task-checkbox").locator("svg")).toHaveCount(1);
  await expect.poll(() => writes).toEqual([{ method: "PATCH", body: { done: true } }]);
  await page.getByRole("button", { name: "撤销", exact: true }).tap();
  await expect.poll(() => writes).toEqual([{ method: "PATCH", body: { done: true } }, { method: "PATCH", body: { done: false } }]);
  await expect(row.getByTestId("task-checkbox").locator("svg")).toHaveCount(0);
});

for (const name of ["推迟", "删除"]) {
  test("左滑展开不写入，点" + name + "才移出今天", async ({ page }) => {
    const { row, writes, tab } = await openList(page);
    await slide(page, row, -98);
    await expect(tab).toHaveAttribute("aria-selected", "true");
    const btn = row.getByRole("button", { name });
    await expect.poll(async () => Math.round((await row.getByTestId("task-item").boundingBox())!.x - (await row.boundingBox())!.x)).toBe(-120);
    expect(writes).toEqual([]);
    await btn.tap();
    if (name === "推迟") {
      await expect.poll(() => writes.length).toBe(1);
      expect(writes[0].method).toBe("PATCH");
      const tomorrow = new Date(Date.now() + 86400000).toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
      expect(writes[0].body?.scheduled_start).toBe(tomorrow + "T10:00:00+08:00");
    } else expect(writes).toEqual([]);
    await expect(row).toHaveCount(0);
    await page.getByRole("button", { name: "撤销", exact: true }).tap();
    await expect(row).toBeVisible();
    if (name === "推迟") {
      await expect.poll(() => writes.length).toBe(2);
      const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
      expect(Date.parse(String(writes[1].body?.scheduled_start))).toBe(Date.parse(today + "T10:00:00+08:00"));
    } else {
      await page.waitForTimeout(4000);
      expect(writes).toEqual([]);
    }
    await page.reload();
    if ((await tab.getAttribute("aria-selected")) !== "true") await tab.tap();
    await expect(row).toBeVisible();
  });
}

test("项目总览点进收集箱，详情行右滑提交完成", async ({ page }) => {
  const { tab, writes, row } = await openList(page);
  await tab.tap();
  await page.getByRole("button", { name: "项目视图" }).tap();
  await expect(row).toHaveCount(0);
  await page.getByTestId("inbox-card").getByRole("button", { name: /收集箱/ }).tap();
  await expect(row).toBeVisible();
  await slide(page, row, 106);
  await expect.poll(() => writes).toEqual([{ method: "PATCH", body: { done: true } }]);
  await expect(page.getByRole("dialog")).toContainText("1/2 已完成");
  await expect(page.getByTestId("inbox-card")).toContainText("1/2");
  await page.getByRole("button", { name: "撤销", exact: true }).tap();
  await expect(page.getByRole("dialog")).toContainText("0/2 已完成");
  await expect(page.getByTestId("inbox-card")).toContainText("0/2");
  expect(writes.map(w => w.body?.done)).toEqual([true, false]);
});

test("取消勾选文案准确，撤销取消应回到已完成", async ({ page }) => {
  const { row, writes } = await openList(page);
  await slide(page, row, 105);
  await expect(page.getByText("已完成「去图书馆还书」")).toBeVisible();
  await row.getByTestId("task-checkbox").tap();
  await expect(page.getByText("已取消完成「去图书馆还书」")).toBeVisible();
  await expect(page.getByText("已完成「去图书馆还书」")).toHaveCount(0);
  await page.getByRole("button", { name: "撤销", exact: true }).tap();
  await expect(row.getByTestId("task-checkbox").locator("svg")).toHaveCount(1);
  await expect.poll(() => writes.map(w => w.body?.done)).toEqual([true, false, true]);
});

test("删除时保留完整撤销窗口，到期只删一次", async ({ page }) => {
  const { row, writes } = await openList(page);
  await slide(page, row, -106);
  await row.getByRole("button", { name: "删除" }).tap();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole("button", { name: "撤销" })).toBeVisible();
  expect(writes).toEqual([]);
  await expect.poll(() => writes.map(w => w.method), { timeout: 8500 }).toEqual(["DELETE"]);
  await expect(row).toHaveCount(0);
});

test("周二将周五事项推迟至周六，保留时间，按开始时间排列", async ({ page }) => {
  const { row, writes } = await openList(page, { future: true });
  const rows = page.getByTestId("swipeable-task-item");
  await expect(rows.first()).toContainText("整理会议笔记");
  await expect(rows.first()).toContainText("09:15");
  await expect(row).toContainText("10:00");
  await expect(page.getByText("今天随时可做的事")).toHaveCount(0);
  await slide(page, row, -106);
  await row.getByRole("button", { name: "推迟" }).tap();
  await expect.poll(() => writes[0]?.body?.scheduled_start).toBe("2026-12-26T10:00:00+08:00");
  await page.getByRole("button", { name: "撤销" }).tap();
  await expect(row).toBeVisible();
  await expect.poll(() => writes[1]?.body?.scheduled_start).toBe("2026-12-25T10:00:00+08:00");
});

test("写入失败后恢复未完成，不提示成功", async ({ page }) => {
  const { row, writes } = await openList(page, { failPatch: true });
  await slide(page, row, 106);
  await expect.poll(() => writes.length).toBe(1);
  await expect(row.getByTestId("task-checkbox").locator("svg")).toHaveCount(0);
  await expect(page.getByText(/已完成「去图书馆还书/)).toHaveCount(0);
  await expect(page.getByText(/失败|暂时离线|未能|未成功/).first()).toBeVisible();
});

test("触摸中断不误完成，360 宽编辑页删除键完整可见", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { row, writes } = await openList(page);
  await slide(page, row, 106, "touchCancel");
  await row.getByText("去图书馆还书", { exact: true }).tap();
  const trash = page.getByTestId("todo-edit-sheet").locator("button").filter({ has: page.locator("svg.lucide-trash-2") });
  await expect(trash).toBeVisible();
  const rect = (await trash.boundingBox())!;
  expect(rect.x + rect.width).toBeLessThanOrEqual(360);
  expect(writes).toEqual([]);
});
