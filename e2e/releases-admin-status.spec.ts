/**
 * E2E 验收测试：releases admin 端点鉴权状态码修复
 *
 * 覆盖 spec: specs/fix-releases-admin-status.md
 *
 * 验收场景：
 *   1. 无 Authorization 头 → 401（而非 500）
 *   2. 无效 JWT → 401（而非 500）
 *   3. 普通用户 JWT（非管理员）→ 403（而非 500）
 *
 * 前置条件：
 *   - cd gateway && pnpm dev（后端 localhost:3001）
 *   - 本组测试为纯 API 断言，无需前端
 *
 * 运行：npx playwright test e2e/releases-admin-status.spec.ts --reporter=list
 */

import { test, expect } from "@playwright/test";

const GW = process.env.GW_URL ?? "http://localhost:3001";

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
  return token;
}

test.describe("releases admin 端点鉴权状态码", () => {
  test("行为 1: 无凭证 → 401", async () => {
    const res = await gw("POST", "/api/v1/releases", {
      version: "9.9.9",
      version_code: 999,
      release_type: "ota",
    });
    expect(res.status).toBe(401);
  });

  test("行为 2: 无效 JWT → 401", async () => {
    const res = await gw(
      "POST",
      "/api/v1/releases",
      { version: "9.9.9", version_code: 999, release_type: "ota" },
      { Authorization: "Bearer invalid.token.here" },
    );
    expect(res.status).toBe(401);
  });

  test("行为 3: 普通用户 JWT → 403", async () => {
    const token = await registerAndLogin();
    const res = await gw("GET", "/api/v1/releases", undefined, {
      Authorization: `Bearer ${token}`,
    });
    expect(res.status).toBe(403);
  });
});
