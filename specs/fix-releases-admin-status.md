---
id: fix-releases-admin-status
title: "Fix: releases admin 端点鉴权错误统一 500 — requireAdmin 对齐 HttpError 契约"
status: completed
backport: ops-dashboard.md#场景 4
domain: infra
risk: low
dependencies: ["ops-dashboard.md"]
superseded_by: null
created: 2026-09-15
updated: 2026-09-15
---

# Fix: releases admin 端点鉴权错误被 Router 降级为 500

## Bug 现象
`gateway/src/routes/releases.ts` 的 4 个 admin 端点（POST /releases、POST /releases/:id/upload、PATCH /releases/:id、GET /releases）在鉴权失败时**一律返回 500**，客户端无法区分「未认证 / 非管理员 / 管理功能未配置」。

## 根因分析
1. **`requireAdmin` 抛错类型不被 Router 识别**（releases.ts:17-30）：抛 `Object.assign(new Error(...), { status })`，但 Router（gateway/src/router.ts:64-66）只对 `instanceof HttpError` 保留 status，其余一律 500 → 401/403/503 全部变成 500。
2. **无效 JWT 未被 convert**：`verifyAccessToken` 直接透传 `jwt.verify` 的 `JsonWebTokenError`/`TokenExpiredError`（普通 Error）→ 同样 500。正确语义应为 401。

> 对照：ops.ts 的 `checkOpsAccess` 已在 handler 内直接 `sendError(res, msg, status)` 返回正确状态码（未沿用抛错模式），本次修复与它对齐语义：无凭证 401 / JWT 无效 401 / 未配置 ADMIN_USER_ID 503 / 非管理员 403。

## 修复方案
`requireAdmin` 改为抛 `HttpError`（http-helpers.ts 已有该类，Router 原生支持），并用 try/catch 包裹 `verifyAccessToken` 将 JWT 错误转为 `HttpError(401)`。不改动路由 handler 结构，改动面仅 releases.ts 一个文件。

⚠️ 同时**调整检查顺序**，与 ops.ts `checkOpsAccess` 对齐（当前代码先查 ADMIN_USER_ID 再查凭证，会导致「未配置 + 无凭证」错误返回 503 而非 401）：
1. 无 Authorization 头 → 401
2. JWT 无效/过期 → 401
3. ADMIN_USER_ID 未配置 → 503
4. userId 非管理员 → 403

### 场景 1.1: 无 Authorization 头 → 401
```
假设 (Given)  请求未携带 Authorization 头
当   (When)   请求任一 releases admin 端点
那么 (Then)   返回 401（而非 500）
```

### 场景 1.2: JWT 无效或过期 → 401
```
假设 (Given)  请求携带无法通过校验的 Bearer token
当   (When)   请求任一 releases admin 端点
那么 (Then)   返回 401（而非 500）
```

### 场景 1.3: 未配置 ADMIN_USER_ID → 503
```
假设 (Given)  服务端未配置 ADMIN_USER_ID 环境变量
当   (When)   请求任一 releases admin 端点（携带合法 JWT）
那么 (Then)   返回 503（管理功能未配置，不静默放行）
```

### 场景 1.4: JWT 有效但非管理员 → 403
```
假设 (Given)  请求携带合法 JWT 但 userId ≠ ADMIN_USER_ID
当   (When)   请求任一 releases admin 端点
那么 (Then)   返回 403
```

### 场景 1.5: 管理员 JWT 正常放行（回归）
```
假设 (Given)  请求携带 userId = ADMIN_USER_ID 的合法 JWT
当   (When)   GET /api/v1/releases
那么 (Then)   返回 200 与版本列表
```

## 验收行为（E2E 锚点）

> 前置：gateway 运行中（:3001）。通过 Playwright API request 直接断言状态码，无需浏览器 UI。

### 行为 1: 无凭证 → 401
1. 不带 Authorization 头请求 POST /api/v1/releases → 401

### 行为 2: 无效 JWT → 401
1. 带 `Bearer invalid.token.here` 请求 POST /api/v1/releases → 401

### 行为 3: 普通用户 JWT → 403
1. API 注册普通用户拿 token，请求 GET /api/v1/releases → 403

## 边界条件
- [x] ADMIN_USER_ID 未配置 + 无凭证 → 401 优先（未认证不应因配置缺失变 503，与 ops.ts 注释语义一致）
- [x] public 端点（/releases/check、/releases/bundles/:filename）不经过 requireAdmin，行为不变
- [x] 错误响应体保持 `{ error: message }` 格式（sendError 既有契约）

## 接口约定
- 4 个 admin 端点鉴权失败状态码：401（无凭证/JWT 无效）/ 403（非管理员）/ 503（未配置 ADMIN_USER_ID）
- 无新增 env、无 schema 变更

## Implementation Phases
- [ ] Phase 1: requireAdmin 改抛 HttpError + JWT 错误转 401
- [ ] Phase 2: E2E 行为 1-3 通过 + 全量回归

## 涉及文件
- `gateway/src/routes/releases.ts` — requireAdmin 对齐 HttpError 契约

## 备注
- 来源于 buglog [2026-09-14] 预存 bug 记录（ops-dashboard 实现期发现）。
- ops.ts 模式（handler 内 sendError）与 HttpError 模式（抛错由 Router 转换）并存于 codebase；本修复选 HttpError，因 releases.ts 的 requireAdmin 是跨 handler 复用的前置函数，抛错模式改动最小且 Router 原生支持。
- INTERNAL_API_TOKEN 内部旁路（ops.ts 支持）本次**不对齐**，releases admin 端点保持仅管理员 JWT；有运维脚本发版需求时另开 spec。
- 场景 1.5 正路径（管理员 200）由单元测试覆盖，不单设 E2E 锚点（E2E 注入管理员 JWT 需与 server 共享 JWT_SECRET + 预设 ADMIN_USER_ID，成本高）。
