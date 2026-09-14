/**
 * releases admin 端点鉴权状态码 — 单元测试
 * spec: specs/fix-releases-admin-status.md 场景 1.1-1.5 + 边界条件
 *
 * 修复目标：requireAdmin 改抛 HttpError，Router 原生保留 status；
 * JWT 错误 try/catch 转 401；检查顺序对齐 ops.ts checkOpsAccess：
 *   无凭证 401 → JWT 无效 401 → ADMIN_USER_ID 未配置 503 → 非管理员 403
 *
 * 测试策略：使用真实 Router + 真实 http-helpers（HttpError/sendError 契约），
 * 仅 mock jwt 校验与 repo 层，验证「抛错 → Router 转换 → 状态码」全链路。
 */
import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("../auth/jwt.js", () => ({
  verifyAccessToken: vi.fn(),
}));

vi.mock("../db/repositories/index.js", () => ({
  appReleaseRepo: {
    findLatest: vi.fn(),
    listAll: vi.fn(),
    findById: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock("../lib/sentry.js", () => ({
  captureException: vi.fn(),
}));

import { Router } from "../router.js";
import { registerReleaseRoutes } from "./releases.js";
import { verifyAccessToken } from "../auth/jwt.js";
import { appReleaseRepo } from "../db/repositories/index.js";

const ADMIN_ID = "admin-user-1";
const SAVED_ADMIN = process.env.ADMIN_USER_ID;

const mockVerify = vi.mocked(verifyAccessToken);
const mockRepo = vi.mocked(appReleaseRepo);

/** 构造最小 fake req/res，驱动真实 Router 返回状态码与响应体 */
async function dispatch(
  method: string,
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
  const router = new Router();
  registerReleaseRoutes(router);

  const req: any = { method, url, headers: { host: "localhost", ...headers } };
  let status = 0;
  let raw = "";
  const res: any = {
    writeHead(s: number) {
      status = s;
      return res;
    },
    end(b?: string) {
      raw = b ?? "";
    },
  };

  await router.handle(req, res);
  return { status, body: raw ? JSON.parse(raw) : null };
}

function bearer(token: string) {
  return { authorization: `Bearer ${token}` };
}

describe("releases admin 鉴权状态码 (regression: fix-releases-admin-status)", () => {
  afterEach(() => {
    vi.clearAllMocks();
    if (SAVED_ADMIN === undefined) {
      delete process.env.ADMIN_USER_ID;
    } else {
      process.env.ADMIN_USER_ID = SAVED_ADMIN;
    }
  });

  // ── 场景 1.1: 无 Authorization 头 → 401（覆盖全部 4 个 admin 端点）──
  it.each([
    ["POST", "/api/v1/releases"],
    ["POST", "/api/v1/releases/rel-1/upload"],
    ["PATCH", "/api/v1/releases/rel-1"],
    ["GET", "/api/v1/releases"],
  ])(
    "should_return_401_when_authorization_header_missing (%s %s)",
    async (method, url) => {
      process.env.ADMIN_USER_ID = ADMIN_ID;
      const r = await dispatch(method, url);
      expect(r.status).toBe(401);
      expect(r.body).toEqual({ error: "Unauthorized" });
    },
  );

  // ── 边界: 未配置 ADMIN_USER_ID + 无凭证 → 401 优先（先于配置检查）──
  it("should_return_401_when_admin_not_configured_and_no_credentials", async () => {
    delete process.env.ADMIN_USER_ID;
    const r = await dispatch("GET", "/api/v1/releases");
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: "Unauthorized" });
  });

  // ── 场景 1.2: JWT 无效 → 401 ──
  it("should_return_401_when_jwt_invalid", async () => {
    process.env.ADMIN_USER_ID = ADMIN_ID;
    mockVerify.mockImplementation(() => {
      throw new Error("invalid signature");
    });
    const r = await dispatch("POST", "/api/v1/releases", bearer("bad.token.here"));
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: "Invalid or expired token" });
  });

  // ── 场景 1.2 边界: JWT 过期 → 401（TokenExpiredError 同样转换）──
  it("should_return_401_when_jwt_expired", async () => {
    process.env.ADMIN_USER_ID = ADMIN_ID;
    const err = new Error("jwt expired");
    err.name = "TokenExpiredError";
    mockVerify.mockImplementation(() => {
      throw err;
    });
    const r = await dispatch("GET", "/api/v1/releases", bearer("expired.token"));
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: "Invalid or expired token" });
  });

  // ── 场景 1.3: 合法 JWT 但未配置 ADMIN_USER_ID → 503 ──
  it("should_return_503_when_admin_user_id_not_configured", async () => {
    delete process.env.ADMIN_USER_ID;
    mockVerify.mockReturnValue({ userId: "any-user" });
    const r = await dispatch("GET", "/api/v1/releases", bearer("valid.token"));
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ error: "ADMIN_USER_ID not configured" });
  });

  // ── 场景 1.4: JWT 有效但非管理员 → 403 ──
  it("should_return_403_when_jwt_valid_but_not_admin", async () => {
    process.env.ADMIN_USER_ID = ADMIN_ID;
    mockVerify.mockReturnValue({ userId: "normal-user" });
    const r = await dispatch("GET", "/api/v1/releases", bearer("valid.token"));
    expect(r.status).toBe(403);
    expect(r.body).toEqual({ error: "Forbidden" });
  });

  // ── 场景 1.5: 管理员 JWT 正路径 → 200 + 版本列表 ──
  it("should_return_200_with_release_list_when_admin_jwt_valid", async () => {
    process.env.ADMIN_USER_ID = ADMIN_ID;
    mockVerify.mockReturnValue({ userId: ADMIN_ID });
    mockRepo.listAll.mockResolvedValue([
      { id: "rel-1", version: "1.4.0", version_code: 140 },
    ] as any);
    const r = await dispatch("GET", "/api/v1/releases", bearer("admin.token"));
    expect(r.status).toBe(200);
    expect(r.body).toEqual([{ id: "rel-1", version: "1.4.0", version_code: 140 }]);
  });

  // ── 边界: public 端点不经过 requireAdmin，行为不变 ──
  it("should_not_require_auth_when_public_check_endpoint_called", async () => {
    delete process.env.ADMIN_USER_ID;
    mockRepo.findLatest.mockResolvedValue(null as any);
    const r = await dispatch("GET", "/api/v1/releases/check?platform=android");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ apk: null, ota: null });
    expect(mockVerify).not.toHaveBeenCalled();
  });
});
