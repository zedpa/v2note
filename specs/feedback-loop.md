---
id: "133"
title: "反馈闭环 — 用户问题从提出到确认关闭"
status: completed
domain: infra
risk: high
dependencies: ["auth-core.md", "fix-gateway-url-mismatch.md"]
superseded_by: null
created: 2026-09-13
updated: 2026-09-14
---

# 反馈闭环（Feedback Loop）— Phase 1 闭环骨架

## 概述

用户在客户端提出的每一个问题，都能被追踪、被修复、被通知、被确认——形成「提出 → 受理 → 修复 → 发版 → 通知 → 用户确认 → 关闭」的完整闭环。用户不再是把反馈丢进黑盒，而是能看到自己问题的处理进度并在修复后得到回访。

**现状链路**（已存在）：客户端反馈表单 → AI 分诊 → 创建 GitHub Issue。
**三个硬伤**（本 spec 修复）：
1. 反馈无持久化——issue number 返回客户端后即丢失，无法回答「我的问题处理到哪了」
2. 去重缓存在内存，gateway 重启即丢，且缓存占位记录的 number=0 有缺陷
3. 链路断头——Issue 创建后用户永远不知道结果

**范围约定**：
- 本 spec 为 Phase 1「闭环骨架」，覆盖反馈落库、状态机、发版通知、用户确认。Phase 2「Agent 自动修复管线」（Issue → Claude Code headless → 测试先行 → PR，分级自动合并）另行立项，本 spec 仅在状态机设计中为其预留 `fixing` 状态。
- **Phase 1 的完整闭环仅覆盖 bug 类反馈**（category=bug）。feature/question/other 类反馈落库、进度可见、照常分诊建 Issue，但不进入自动回访确认流——由人工在 Issue 中跟进答复，Issue 关闭后状态直接置 `closed`（close_reason=manual），不发回访通知。

## 1. 反馈落库与进度可见

### 场景 1.1: 用户提交反馈后可查看处理进度
```
假设 (Given)  用户已登录且提交过至少一条反馈
当   (When)   用户打开「我的反馈」列表
那么 (Then)   每条反馈显示标题、类型、提交时间和当前状态文案
并且 (And)    列表按提交时间倒序排列
```

内部状态到用户可见文案的映射约定：

| 内部状态 | 用户可见文案 |
|---------|-------------|
| received | 已收到 |
| duplicate | 已收到（与已有反馈合并跟踪） |
| fixing / reopened | 处理中 |
| fixed_pending_release | 已修复，待发版 |
| awaiting_confirm | 已修复待确认 |
| closed（close_reason=user_confirmed） | 已关闭（已确认解决） |
| closed（close_reason=timeout） | 已关闭（超时未确认） |
| closed（close_reason=wontfix） | 已关闭（经评估暂不处理） |
| closed（close_reason=manual） | 已关闭 |

### 场景 1.2: 提交反馈即落库
```
假设 (Given)  用户已登录
当   (When)   用户打开侧边栏进入「设置」，点击「意见反馈」，输入问题描述并提交
那么 (Then)   用户看到「感谢反馈」提示
并且 (And)    该反馈立即出现在「我的反馈」列表中，状态为「已收到」
```

> 入口约定：反馈入口从首页浮动按钮迁移到「设置」页（首页不再显示浮动反馈按钮，避免干扰主体验）；「我的反馈」入口在反馈抽屉内。

### 场景 1.3: 重复反馈归入已有问题
```
假设 (Given)  用户提交的反馈与近期已有反馈高度相似（全局范围比对，不限于当前用户）
当   (When)   用户提交该反馈
那么 (Then)   用户看到「感谢反馈」提示（提交即时返回，不等待分诊完成）
并且 (And)    后台分诊完成后，「我的反馈」列表中该条目标记为重复并指向同一处理进度
并且 (And)    gateway 重启后，相同反馈仍能被识别为重复
```

## 2. 修复发版后通知用户

### 场景 2.1: 问题修复并随版本发布后用户收到回访通知
```
假设 (Given)  用户的 bug 类反馈对应的问题已被修复，且修复包含在新发布版本中
当   (When)   系统完成新版本发布登记
那么 (Then)   该用户收到一条通知：「你反馈的《XXX》已在 vX.Y.Z 中修复，问题是否已解决？」
并且 (And)    「我的反馈」中该条状态变为「已修复待确认」
并且 (And)    提交过重复条目（并入同一问题）的其他用户同样收到回访通知
```

### 场景 2.2: 未随当前版本修复的反馈不被通知
```
假设 (Given)  用户有一条反馈问题尚未修复
当   (When)   系统完成新版本发布登记
那么 (Then)   该用户不会收到关于该反馈的回访通知
```

## 3. 用户确认关闭

### 场景 3.1: 用户确认已解决
```
假设 (Given)  用户收到「已修复待确认」的回访通知
当   (When)   用户在「我的反馈」列表对该条目点击「已解决」
那么 (Then)   该反馈状态变为「已关闭（已确认解决）」
并且 (And)    对应的 GitHub Issue 被追加一条「用户确认已修复」的评论并关闭
```

### 场景 3.2: 用户反馈未解决
```
假设 (Given)  用户收到「已修复待确认」的回访通知
当   (When)   用户在「我的反馈」列表对该条目点击「未解决」并补充说明（可选）
那么 (Then)   该反馈状态变为「重新打开」（展示为「处理中」）
并且 (And)    对应的 GitHub Issue 被重新打开并追加用户的补充说明
并且 (And)    该反馈重新进入处理队列
```

### 场景 3.3: 长期未确认的反馈自动关闭
```
假设 (Given)  用户的反馈处于「已修复待确认」状态超过 14 天
当   (When)   系统每日检查到达
那么 (Then)   该反馈状态自动变为「已关闭（超时未确认）」
并且 (And)    对应的 GitHub Issue 被追加一条「超时未确认，自动关闭」的评论
```

## 4. 状态回流（GitHub → 网关）

### 场景 4.1: Issue 以「已完成」原因关闭时同步状态
```
假设 (Given)  某反馈已关联 GitHub Issue
当   (When)   系统收到该 Issue 以 completed 原因关闭的 webhook 事件
那么 (Then)   该反馈状态变为「已修复待发版」
并且 (And)    同一 Issue 关联的所有反馈条目（含并入的重复条目）同步更新
```

### 场景 4.2: Issue 被重新打开时同步状态
```
假设 (Given)  某反馈处于「已修复待发版」「已修复待确认」或「已关闭」状态
当   (When)   系统收到该 Issue 被重新打开的 webhook 事件
那么 (Then)   该反馈状态回到「处理中」，并重新走完整修复流程（用户会再次收到回访）
```

## 验收行为（E2E 锚点）

> 以下描述纯用户视角的操作路径，不涉及内部实现，用于生成独立的 E2E 测试。
> E2E 测试必须在实现代码之前生成，且实现阶段禁止修改 E2E 测试。
> 测试环境约定：E2E 通过环境变量注入固定的 `GITHUB_WEBHOOK_SECRET` 与 `INTERNAL_API_TOKEN`，webhook 请求按约定算法签名。

### 行为 1: 提交反馈后进度可见
1. 用户登录客户端，点击头像打开侧边栏，进入「设置」，点击「意见反馈」
2. 用户输入问题描述（至少 5 个字）并提交
3. 页面提示「感谢反馈」
4. 用户在反馈抽屉内打开「我的反馈」，看到刚提交的条目，状态为「已收到」

### 行为 2: 修复发版 → 回访 → 确认关闭
1. 用户已有一条反馈（通过行为 1 创建；测试通过内部补关联端点为其关联一个 issue number）
2. 模拟该反馈的 GitHub Issue 被以 completed 原因关闭（调用 webhook 端点，带合法签名）
3. 模拟新版本发布登记（调用发布登记端点，带内部 token）
4. 用户收到回访通知，「我的反馈」中该条状态为「已修复待确认」
5. 用户在「我的反馈」列表对该条目点击「已解决」
6. 该反馈状态变为「已关闭」

### 行为 3: 用户点「未解决」重新打开
1. 前置同行为 2 步骤 1-4
2. 用户点击「未解决」，补充说明「问题依然存在」
3. 该反馈状态变为「处理中」

## 边界条件

- [ ] 反馈描述少于 5 字 → 拒绝提交并提示（既有行为，保持不变）
- [ ] 同一用户连续提交多条反馈 → 各自独立落库、独立跟踪
- [ ] 去重服务（嵌入）不可用 → 跳过去重直接创建，不阻塞提交
- [ ] GitHub API 不可用 → 反馈仍落库（status=received），issue 关联字段为空，后台可补关联
- [ ] webhook 签名不合法 → 拒绝（401），不处理事件
- [ ] webhook 携带的 issue number 无对应反馈 → 忽略并记日志，不报错
- [ ] Issue 以 not_planned 原因关闭 → 状态置 closed（close_reason=wontfix），**不发送「已修复」回访**，展示为「已关闭（经评估暂不处理）」
- [ ] 同一 webhook 事件重复投递（GitHub 重试） → 幂等，重复处理不改变最终状态
- [ ] webhook 事件乱序到达（如 closed 晚于 reopened 到达） → 以事件携带的时间戳与当前 status_at 比较，旧事件不覆盖新状态
- [ ] 用户点击「已解决/未解决」时反馈已不处于待确认状态 → 幂等处理，返回当前状态
- [ ] 原反馈状态变化时，所有 duplicate_of 指向它的重复条目跟随同步（因重复条目同样记录 github_issue，由同一 webhook 事件驱动）
- [x] 异步分诊（markDuplicate）与状态回流（link-issue/webhook/release）并发操作同一行 → markDuplicate 带 `AND status='received'` 守卫（已推进的反馈不被打回 duplicate）+ `github_issue=COALESCE(github_issue,$3)`（不覆盖已关联的 issue）。见 buglog 2026-09-14
- [ ] 发布登记时同一版本重复登记 → 幂等，不重复发送通知
- [ ] 未登录用户 → 反馈功能不可用（既有鉴权，保持不变）
- [ ] 自动关闭的 14 天期限 → 以状态变为「已修复待确认」的时间（status_at）起算
- [ ] feature/question/other 类反馈的 Issue 关闭 → 状态直接置 closed（close_reason=manual），不发回访通知

## 接口约定

### 数据模型（新表 feedback，migration 078）

```sql
CREATE TABLE feedback (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid REFERENCES app_user(id) ON DELETE CASCADE,  -- 可空：sentry 来源无用户；⚠️ 必须指向本项目用户表 app_user，不是 Supabase auth.users（见 buglog 2026-09-14）
  source          text NOT NULL DEFAULT 'in-app' CHECK (source IN ('in-app','sentry')),
  description     text NOT NULL,
  category        text NOT NULL DEFAULT 'bug',   -- bug | feature | question | other
  platform        text,
  title           text,                          -- 分诊生成的标题
  title_embedding vector(1024),                  -- 全局去重用，与 record/wiki_page 同维度
  severity        text,                          -- P0/P1/P2/P3
  domain        text,                            -- 模块域
  status          text NOT NULL DEFAULT 'received' CHECK (status IN (
    'received','duplicate','fixing','fixed_pending_release',
    'awaiting_confirm','closed','reopened')),
  close_reason    text CHECK (close_reason IN (
    'user_confirmed','timeout','wontfix','manual')),  -- 仅 closed 时有值
  github_issue    integer,                       -- 关联 issue number；重复条目同样记录，可空
  duplicate_of    uuid REFERENCES feedback(id) ON DELETE SET NULL,
  fix_version     text,                          -- 修复进入的版本号
  status_at       timestamptz NOT NULL DEFAULT now(),  -- 当前状态进入时间
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_feedback_user ON feedback(user_id, created_at DESC);
CREATE INDEX idx_feedback_issue ON feedback(github_issue) WHERE github_issue IS NOT NULL;
```

### API

```
POST /api/v1/feedback                    -- 提交反馈：同步部分只校验+落库（status=received），立即返回
    -- AI 分诊 / 全局去重 / GitHub 建单在后台异步执行，状态异步流转 received → fixing / duplicate
    -- 响应契约：{ status: "received", message: "感谢反馈！…" }（不再返回同步分诊结果）
GET  /api/v1/feedback/mine               -- 当前用户的反馈列表（含状态与 close_reason）
POST /api/v1/feedback/:id/confirm        -- Body: { resolved: boolean, note?: string }
    -- 鉴权：:id 必须属于当前用户，否则返回 404（不泄露他人反馈存在性）
POST /api/v1/webhooks/github             -- GitHub issues webhook（closed/reopened）
    -- 鉴权：校验 X-Hub-Signature-256（GITHUB_WEBHOOK_SECRET）
POST /api/v1/internal/release            -- 发布登记，Body: { version: string }
    -- 鉴权：内部 token（INTERNAL_API_TOKEN，非用户 JWT），由发布脚本调用
POST /api/v1/internal/feedback/:id/link-issue  -- 补关联 GitHub issue，Body: { issue: number }
    -- 鉴权：内部 token；用于「GitHub API 不可用时反馈先落库、事后补关联」的运维场景，
    -- E2E 也借此构造状态回流的前置（本地开发不配置 GITHUB_TOKEN）
```

### 状态机

```
received ──分诊+建 issue──→ fixing ──issue closed(completed)──→ fixed_pending_release
   └──重复──→ duplicate（记录同一 github_issue，状态跟随回流）
fixed_pending_release ──发布登记──→ awaiting_confirm ──用户已解决──→ closed(user_confirmed)
                                        ├──用户未解决──→ reopened ──→ fixing
                                        └──14 天超时──→ closed(timeout)
issue closed(not_planned) ──→ closed(wontfix)   # 不发回访
issue reopened（fixing 之外任意状态）──→ fixing   # 重新走全流程
```

## 依赖

- 既有：feedback 路由 + triage 分诊 + github.ts（createGitHubIssue/addIssueComment）
- 新增：github.ts 增加 closeIssue/reopenIssue 封装（场景 3.1/3.2 需要）
- 既有：notification 表与通知推送链路（回访通知复用；确认操作入口在「我的反馈」列表条目上，通知点击仅跳转列表，**不改 notification 表结构**）
- 新增：migration 078（feedback 表）、GitHub repo webhook 配置（secret）、发布脚本调用登记端点
- 自动关闭每日检查复用 gateway 既有 scheduler/jobs 基建，不新造定时机制
- Phase 2 预留：Agent 自动修复管线消费 `fixing` 状态队列

## Implementation Phases (实施阶段)

- [x] Phase 1.1: migration 078 + feedback repo + 提交落库 + 去重 DB 化（全局 title_embedding 相似度查询）
- [x] Phase 1.2: 「我的反馈」API + 客户端列表入口（反馈表单旁）
- [x] Phase 1.3: GitHub webhook（签名校验 + issues 事件 + 幂等/乱序处理）+ 状态回流
- [x] Phase 1.4: 发布登记端点 + 回访通知 + 确认/重开 API（含 closeIssue/reopenIssue）+ 自动关闭任务
- [x] Phase 1.5: 客户端「我的反馈」确认交互 + E2E 验证（feedback-loop E2E 5 步全绿，连续两次）

## 备注

- **Phase 2 方向（已决策，另行立项）**：Agent 自动修复管线采用「分级自动」——P2/P3 在测试全绿后可自动合并发版，P0/P1 必须人工 review PR。本 spec 的状态机（`fixing` → `fixed_pending_release`）已为其预留。
- **与 AI-Native Ops 的关系**：Ops 系统是「机器报错 → 人」（Sentry → Issue），本闭环是「人报问题 → 机器修 → 人确认」。两者共享 triage/github 基建，Phase 5 仪表盘落地时应合并展示。
- **既有硬伤修复并入本 spec**：内存去重缓存改为全局 DB 查询（feedback.title_embedding 相似度，取最近 100 条比对），同时修复 number=0 占位缺陷（场景 1.3 覆盖重启后去重）。
- **已知取舍（MVP）**：14 天自动关闭不校验用户 App 版本是否 ≥ fix_version——用户未升级时可能被超时关闭，接受此风险，后续可按需加版本比对。
- 通知文案遵循「AI 沉默为主」原则的例外：回访通知是用户主动发起反馈的**应答**，不属于打扰。
- **Sentry 告警落库**：Sentry webhook 的告警同样写入 feedback 表（source='sentry'，user_id=null），用于跨重启去重；sentry 行不出现在「我的反馈」（无属主），不参与回访通知与状态回流驱动的用户沟通。
