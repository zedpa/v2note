---
id: "134"
title: "运营仪表盘（Ops Dashboard）— AI-Native Ops Phase 5"
status: completed
domain: infra
risk: high
dependencies: ["feedback-loop.md", "auth-core.md"]
superseded_by: null
created: 2026-09-14
updated: 2026-09-14
---

# 运营仪表盘（Ops Dashboard）— AI-Native Ops Phase 5

## 概述

为创始人提供一个页面看清「机器报错 / 用户反馈 → 修复 → 发版 → 用户确认」全链路健康度：反馈漏斗、最近反馈、发版记录、核心使用指标。AI-Native Ops 系统（Sentry 感知 → Triage → GitHub Issue → 自动修复 → 发布管道）与反馈闭环共享 triage/github 基建，本仪表盘将两条线合并展示，是 Ops 系统的最后一块拼图（Phase 1-4 已完成）。

**权限模型**：
- `/ops` 页面与 `GET /api/v1/ops/overview` 仅管理员可见（JWT userId === ADMIN_USER_ID，复用 releases.ts 的 requireAdmin 模式）
- 运维脚本可用 `Bearer INTERNAL_API_TOKEN` 访问（复用 feedback-loop 的 checkInternalToken，非 production 缺省回落 `e2e-internal-token`）
- 两种凭证任一通过即放行

## 1. 反馈漏斗总览

### 场景 1.1: 状态分布卡片
```
假设 (Given)  管理员已登录，反馈流水线中有各状态的反馈
当   (When)   打开 /ops 页面
那么 (Then)   页面顶部显示反馈状态漏斗卡片：已收到 / 修复中 / 已修复待发版 / 待用户确认 / 已关闭 / 重复 / 重开，各卡片显示对应数量
并且 (And)    显示反馈总量、应用内来源数、Sentry 来源数、已关联 Issue 数
```

### 场景 1.2: 最近反馈列表
```
假设 (Given)  反馈流水线中有多条反馈
当   (When)   打开 /ops 页面并查看「最近反馈」区域
那么 (Then)   显示最近 20 条反馈，每条包含标题（无标题时显示描述摘要）、来源、严重度、状态、提交时间
并且 (And)    已关联 GitHub Issue 的条目显示 issue 编号
```

## 2. 发版记录

### 场景 2.1: 最近发版列表
```
假设 (Given)  系统已登记过若干次发版
当   (When)   打开 /ops 页面并查看「最近发版」区域
那么 (Then)   显示最近 10 条发版记录，每条包含版本号、发布类型（apk/ota）、平台、是否启用、发布时间
```

## 3. 使用指标

### 场景 3.1: 核心指标卡片
```
假设 (Given)  系统中已有用户与记录数据
当   (When)   打开 /ops 页面
那么 (Then)   显示核心指标：用户总数、7 日活跃用户数、记录总数、24 小时新增记录数
```

## 4. 权限控制

### 场景 4.1: 未登录访问
```
假设 (Given)  用户未登录
当   (When)   用户打开 /ops 页面
那么 (Then)   页面显示「无权限」提示
并且 (And)    不显示任何反馈/发版/指标数据
```

### 场景 4.2: 非管理员访问
```
假设 (Given)  用户已登录但不是管理员
当   (When)   用户打开 /ops 页面
那么 (Then)   页面显示「无权限」提示
并且 (And)    不显示任何反馈/发版/指标数据
```

### 场景 4.3: 运维脚本内部 token 访问
```
假设 (Given)  运维脚本持有 INTERNAL_API_TOKEN
当   (When)   收到携带 Bearer INTERNAL_API_TOKEN 的概览数据请求时
那么 (Then)   返回完整概览数据（同管理员视图）
```

### 场景 4.4: releases admin 端点鉴权状态码契约（回写自 fix-releases-admin-status）
```
假设 (Given)  releases 的 4 个 admin 端点（POST /releases、POST /releases/:id/upload、PATCH /releases/:id、GET /releases）
当   (When)   请求 releases admin 端点且鉴权失败
那么 (Then)   状态码按序判别：无 Authorization 头 → 401；JWT 无效/过期 → 401；ADMIN_USER_ID 未配置 → 503；userId 非管理员 → 403
并且 (And)    不再统一降级为 500（requireAdmin 改抛 HttpError，由 Router 保留 status）
并且 (And)    检查顺序为 凭证 → 配置 → 身份比对（未配置 + 无凭证时返回 401 而非 503）
并且 (And)    INTERNAL_API_TOKEN 旁路不适用于 releases admin 端点（仅 ops 路由支持）
```

## 5. 异常与边界

### 场景 5.1: 空数据
```
假设 (Given)  系统无任何反馈/发版记录
当   (When)   打开 /ops 页面
那么 (Then)   漏斗卡片显示 0，列表区域显示空状态文案
并且 (And)    页面不报错、不出现未捕获异常
```

### 场景 5.2: 接口失败
```
假设 (Given)  管理员已登录
当   (When)   打开 /ops 页面时网络中断或服务端异常
那么 (Then)   页面显示错误提示与重试入口
并且 (And)    不渲染半成品数据
```

### 场景 5.3: 管理员身份未配置
```
假设 (Given)  服务端未配置 ADMIN_USER_ID
当   (When)   任何用户请求概览数据（仅用户 JWT，无内部 token）
那么 (Then)   接口返回 503（管理功能未配置），页面显示无权限提示
```

## 验收行为（E2E 锚点）

> 以下描述纯用户视角的操作路径，不涉及内部实现，用于生成独立的 E2E 测试。
> E2E 测试必须在实现代码之前生成，且实现阶段禁止修改 E2E 测试。

### 行为 1: 未登录拦截
1. 用户在未登录状态打开 /ops 页面
2. 页面应显示「无权限」提示，不出现反馈数据

### 行为 2: 接口权限分层（API 级）
1. 无凭证请求概览接口 → 拒绝（401）
2. 普通用户凭证请求 → 拒绝（403）
3. 内部 token 请求 → 返回概览数据，包含反馈状态分布、最近反馈、发版列表、使用指标四个部分

### 行为 3: 管理员仪表盘渲染
1. 管理员打开 /ops 页面（E2E 中通过网络拦截注入概览数据，验证纯渲染）
2. 页面应显示状态漏斗卡片（含数量）、最近反馈列表、最近发版列表、核心指标卡片
3. 反馈条目显示状态文案与 issue 编号

## 边界条件
- [x] 空数据（无反馈/无发版）→ 空状态文案而非崩溃
- [x] 超长列表 → 后端 limit（反馈 20 / 发版 10），前端不分页
- [x] 并发 → 只读聚合查询，无写操作
- [x] 网络中断 → 错误提示 + 重试
- [x] 时区：时间字段一律 ISO 8601 带 Z；前端 `new Date(iso)` 本地解析，禁止裸时间
- [x] sentry 来源反馈 user_id 为 null → 聚合统计不受影响
- [x] ADMIN_USER_ID 未配置 → 503 而非静默放行

## 接口约定

`GET /api/v1/ops/overview`

鉴权：管理员 JWT（userId === ADMIN_USER_ID）或 `Bearer INTERNAL_API_TOKEN`，任一通过。

输出：
```typescript
interface OpsOverview {
  feedback: {
    /** 各状态数量，键覆盖全部 7 个 FeedbackStatus */
    byStatus: Record<FeedbackStatus, number>;
    totals: { total: number; inApp: number; sentry: number; linkedIssue: number };
    /** 最近 20 条，按 created_at 倒序 */
    recent: Array<{
      id: string;
      title: string | null;
      description: string;
      source: "in-app" | "sentry";
      severity: string | null;
      status: FeedbackStatus;
      githubIssue: number | null;
      createdAt: string;  // ISO 8601 Z
    }>;
  };
  /** 最近 10 条发版，按 created_at 倒序 */
  releases: Array<{
    id: string;
    version: string;
    versionCode: number;
    platform: string;
    releaseType: string;
    isActive: boolean;
    createdAt: string;
  }>;
  metrics: {
    totalUsers: number;
    activeUsers7d: number;
    totalRecords: number;
    recordsLast24h: number;
  };
}
```

错误：401（无凭证）/ 403（非管理员）/ 503（ADMIN_USER_ID 未配置且未走内部 token）。

## 依赖
- feedback 表（migration 078，feedback-loop.md）
- app_release 表（releases.ts 已有 requireAdmin 模式可复用）
- users / record 表（指标聚合）
- checkInternalToken（feedback-loop.ts 已导出）

## Implementation Phases (实施阶段)
- [x] Phase 1: gateway `routes/ops.ts` + 聚合 repo 查询 + 单元测试（权限分层 / 聚合正确性 / 空数据）
- [x] Phase 2: 前端 `app/ops/page.tsx` 仪表盘 + E2E 验收（3/3 通过，全量回归无新增失败）

## 备注
- 本 spec 是 AI-Native Ops 的 Phase 5（前 4 个 Phase 代码已完成：感知层/CI/自动修复/发布管道，见项目记忆）
- 反馈闭环 spec（feedback-loop.md）「与 AI-Native Ops 的关系」一节明确：Phase 5 仪表盘落地时应合并展示两条线
- 不做实时刷新，进入页面拉取一次 + 手动刷新按钮即可（运营场景低频）
- 前端页面不进移动端主导航，直接 URL 访问（/ops），桌面端使用场景
