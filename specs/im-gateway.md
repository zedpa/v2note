---
id: "132"
title: "IM 平台网关 — 多平台消息接入与用户隔离"
status: active
domain: infra
risk: high
dependencies: ["054a-auth-core.md", "global-quick-capture.md"]
superseded_by: null
created: 2026-04-29
updated: 2026-04-29
---

# IM 平台网关 — 多平台消息接入与用户隔离

## 概述

让用户在任意 IM 平台（Telegram / 微信公众号 / 飞书 / 钉钉 / Discord 等）直接发送文字、语音、图片，自动创建 Record 并流入 V2Note 认知管线（Layer 1-3 → Wiki Page / Todo）；同时支持从 IM 接收每日简报、待办提醒等通知推送。

**产品定位**：IM 是轻量捕获入口 + 通知出口，不是完整交互界面。重交互（编辑、浏览、Wiki）留在 App 内。`/ask` 命令提供精简版 AI 对话，不维护长会话（仅携带最近 5 条上下文），完整对话引导至 App。

**与 external-integration.md 的关系**：本 spec 处理用户**主动通过 IM Bot 发送的第一人称输入**（走 processEntry AI 分类，产出 Record → Wiki Page / Todo）；external-integration 场景 3 处理的是**被动转发/分享的外部素材**（直接归为 material，降权不参与涌现）。两者入口不同、语义不同、处理路径不同。

**架构参考**：[NousResearch/hermes-agent](https://github.com/NousResearch/hermes-agent) 的适配器模式 + Session Key 隔离 + 配对验证。

**核心数据流**：IM 平台消息 → IMAdapter 标准化为 InboundMessage → IMMessageHandler 解析绑定关系 → 创建 Record (source_context="im") → 调用 processEntry() 进入 Layer 1-3 管线 → 回复确认消息。

---

## 1. 用户绑定（Pairing）

### 场景 1.1: App 内发起绑定
```
假设 (Given)  用户已登录 V2Note App
当   (When)   用户打开「设置 → IM 绑定」页面，选择 Telegram
那么 (Then)   页面显示一个 8 位绑定码和有效期倒计时（5 分钟）
并且 (And)    页面显示操作指引："在 Telegram 中向 @V2NoteBot 发送此绑定码"
```

### 场景 1.2: IM 侧完成绑定
```
假设 (Given)  用户已在 App 获取绑定码 "ABCD1234"
当   (When)   用户在 Telegram 向 V2NoteBot 发送 "ABCD1234"
那么 (Then)   Bot 回复 "绑定成功！你现在可以直接发消息给我，内容将自动记录到念念有路。"
并且 (And)    App 内「IM 绑定」页面实时更新，显示 Telegram 已绑定 + 绑定时间
```

### 场景 1.3: 绑定码过期
```
假设 (Given)  用户获取绑定码已超过 5 分钟
当   (When)   用户在 IM 中发送过期的绑定码
那么 (Then)   Bot 回复 "绑定码已过期，请在 App 内重新获取"
```

### 场景 1.4: 解除绑定
```
假设 (Given)  用户已绑定 Telegram
当   (When)   用户在 App 设置中点击「解除绑定」并确认
那么 (Then)   Telegram 侧 Bot 发送 "已解除绑定，后续消息将不再同步"
并且 (And)    App 显示 Telegram 为「未绑定」状态
```

### 场景 1.5: 未绑定用户首次使用
```
假设 (Given)  用户尚未将此 Telegram 账号绑定到任何 V2Note 账户
当   (When)   用户在 Telegram 向 V2NoteBot 发送任意消息
那么 (Then)   Bot 回复引导文案："你还没有绑定 V2Note 账户。请在 App → 设置 → IM 绑定 中获取绑定码，然后发给我。"
```

### 场景 1.6: 重复绑定防护
```
假设 (Given)  此 Telegram 账号已绑定到用户 A
当   (When)   用户 B 在 App 获取绑定码并在同一个 Telegram 账号发送
那么 (Then)   Bot 回复 "此 Telegram 账号已绑定到其他 V2Note 用户，请先在原账户中解除绑定"
```

---

## 2. 消息捕获（Inbound）

### 场景 2.1: 文字消息 → Record
```
假设 (Given)  用户已绑定 Telegram
当   (When)   用户在 Telegram 发送 "刚读完《思考快与慢》，系统1的直觉判断太有意思了"
那么 (Then)   Bot 回复 "✓ 已记录"（1 秒内）
并且 (And)    用户在 App 时间线中看到这条内容，来源标记为 "Telegram"
```

### 场景 2.2: 语音消息 → Record
```
假设 (Given)  用户已绑定 Telegram
当   (When)   用户在 Telegram 发送一段语音消息
那么 (Then)   Bot 回复 "✓ 语音已收到，正在处理"
并且 (And)    处理完成后，用户在 App 时间线中看到转写后的文字 + 可播放的原始语音
```

### 场景 2.3: 图片消息 → Record (with attachment)
```
假设 (Given)  用户已绑定 Telegram
当   (When)   用户在 Telegram 发送一张照片，附带文字说明 "今天的会议白板"
那么 (Then)   Bot 回复 "✓ 图片已记录"
并且 (And)    用户在 App 时间线中看到图片缩略图 + 文字说明，来源标记为 "Telegram"
```

### 场景 2.4: 命令式快捷操作
```
假设 (Given)  用户已绑定 Telegram
当   (When)   用户发送 "/todo 周五前交报告"
那么 (Then)   Bot 回复 "✓ 待办已创建：周五前交报告"
并且 (And)    用户在 App 待办列表中看到该条目
```

### 场景 2.5: 查询命令
```
假设 (Given)  用户已绑定 Telegram
当   (When)   用户发送 "/today"
那么 (Then)   Bot 回复今日摘要：待办数量、已完成数量、最近 3 条日记标题
```

### 场景 2.6: 对话模式
```
假设 (Given)  用户已绑定 Telegram
当   (When)   用户发送 "/ask 我上周关于项目管理提到过什么？"
那么 (Then)   Bot 调用 V2Note 参谋 AI，返回基于认知上下文的回答
并且 (And)    回答长度适配 IM 阅读习惯（精简版，附 "在 App 中查看完整对话" 链接）
```

---

## 3. 通知推送（Outbound）

### 场景 3.1: 每日简报推送
```
假设 (Given)  用户已绑定 Telegram 并开启「IM 简报推送」
当   (When)   到达用户设定的早报时间
那么 (Then)   Bot 在 Telegram 推送精简版早报（今日待办 + 昨日回顾摘要）
```

### 场景 3.2: 待办提醒推送
```
假设 (Given)  用户有一个设置了提醒的待办
当   (When)   到达提醒时间
那么 (Then)   Bot 在用户绑定的 IM 平台推送提醒（标题 + 时间 + "标记完成" 快捷回复）
```

### 场景 3.3: 用户回复快捷操作
```
假设 (Given)  用户收到待办提醒推送
当   (When)   用户回复 "done" 或 "完成"
那么 (Then)   Bot 回复 "✓ 已标记完成"
并且 (And)    App 中对应待办状态更新为已完成
```

### 场景 3.4: 推送频率控制
```
假设 (Given)  用户在设置中将 IM 推送设为「仅重要」
当   (When)   系统产生低优先级通知
那么 (Then)   该通知不发送到 IM，仅在 App 内可见
```

---

## 4. 多平台管理

### 场景 4.1: 同时绑定多个平台
```
假设 (Given)  用户已绑定 Telegram
当   (When)   用户在 App 中继续绑定飞书
那么 (Then)   两个平台均可发送消息创建 Record
并且 (And)    App「IM 绑定」页面显示两个平台的绑定状态
```

### 场景 4.2: 推送渠道选择
```
假设 (Given)  用户同时绑定了 Telegram 和飞书
当   (When)   用户在设置中将「推送首选渠道」设为飞书
那么 (Then)   每日简报和待办提醒仅发送到飞书
并且 (And)    两个平台仍均可捕获消息
```

### 场景 4.3: 平台不可用降级
```
假设 (Given)  用户首选推送渠道为飞书
当   (When)   系统尝试推送时飞书连接异常（如 token 过期）
那么 (Then)   系统自动降级到 App 内推送
并且 (And)    App 内显示 "飞书连接异常，请重新授权" 提示
```

---

## 5. 群组场景

### 场景 5.1: 群组中 @bot 捕获
```
假设 (Given)  用户已绑定 Telegram，且 V2NoteBot 在某个群组中
当   (When)   用户在群组中发送 "@V2NoteBot 这个想法值得记录"
那么 (Then)   Bot 在群组中回复 "✓ 已为 [用户名] 记录"
并且 (And)    消息仅写入发送者的 V2Note 账户，不影响群组其他成员
```

### 场景 5.2: 群组中其他人消息不响应
```
假设 (Given)  群组中有未绑定 V2Note 的成员
当   (When)   该成员 @V2NoteBot 发送消息
那么 (Then)   Bot 回复 "你尚未绑定 V2Note 账户，私聊我获取绑定指引"
```

---

## 验收行为（E2E 锚点）

> 以下描述纯用户视角的操作路径，不涉及内部实现，用于生成独立的 E2E 测试。

### 行为 1: 绑定→捕获→App 可见全链路
1. 用户在 App「设置 → IM 绑定」选择 Telegram，获取绑定码
2. 用户在 Telegram 向 Bot 发送绑定码
3. Bot 回复绑定成功
4. 用户在 Telegram 发送 "测试消息"
5. Bot 回复 "✓ 已记录"
6. 用户在 App 时间线刷新，看到 "测试消息"，来源为 "Telegram"

### 行为 2: 命令式待办创建
1. 用户在 Telegram 发送 "/todo 买牛奶"
2. Bot 回复 "✓ 待办已创建：买牛奶"
3. 用户打开 App 待办页，看到 "买牛奶" 在列表中

### 行为 3: 待办提醒 → IM 回复完成
1. 用户在 App 创建待办并设定提醒时间
2. 提醒时间到达，Telegram Bot 推送提醒
3. 用户回复 "done"
4. Bot 回复 "✓ 已标记完成"
5. App 中待办状态变为已完成

### 行为 4: 解除绑定后消息不再处理
1. 用户在 App 解除 Telegram 绑定
2. 用户在 Telegram 发送消息
3. Bot 回复绑定引导文案，不记录内容

---

## 边界条件

- [ ] 绑定码暴力破解：同一 IM 账号 5 分钟内最多尝试 5 次，超限后锁定 30 分钟
- [ ] 消息 flooding：同一用户 1 分钟内最多处理 30 条消息，超限静默丢弃并通知用户
- [ ] 超长消息：>5000 字符截断，回复提示 "消息过长，仅记录前 5000 字"
- [ ] 不支持的消息类型（贴纸、视频、位置、文档）：回复 "暂不支持此类型消息，请发送文字、语音或图片"
- [ ] Bot 被用户 block/移除后，推送失败应静默降级，不重试
- [ ] 平台 API 限流：遵守各平台 rate limit，使用指数退避重试
- [ ] 并发绑定：两个设备同时发起绑定，仅第一个生效
- [ ] 跨平台消息去重：同一内容（精确文本 hash 匹配）10 秒内从不同平台发送，只创建一条 Record
- [ ] 消息编辑/撤回：MVP 阶段忽略 IM 侧编辑事件，不同步撤回（已创建的 Record 保留）
- [ ] 引用消息：replyToText 作为上下文附加到 Record 的 metadata，不单独创建额外 Record
- [ ] 语音消息媒体 URL 必须同步下载（平台 URL 通常 1 小时过期），ASR 处理可异步
- [ ] 绑定码并发消费：两个 IM 账号同时发送同一绑定码，数据库原子更新确保仅一个成功
- [ ] 用户删除账户：im_bindings 级联删除，IM Bot 侧下次消息时发现绑定不存在，回复引导绑定文案

---

## 接口约定

### 适配器接口

```typescript
/** 所有 IM 平台适配器的统一接口 */
interface IMAdapter {
  readonly platform: IMPlatform;
  
  /** 连接平台（启动 Webhook/长轮询/WebSocket） */
  connect(): Promise<void>;
  
  /** 断开连接并清理资源 */
  disconnect(): Promise<void>;
  
  /** 注册消息处理回调 */
  onMessage(handler: (msg: InboundMessage) => Promise<void>): void;
  
  /** 发送消息到指定会话 */
  send(chatId: string, content: OutboundMessage): Promise<SendResult>;
}

type IMPlatform = 'telegram' | 'wechat_mp' | 'feishu' | 'dingtalk' | 'discord';

interface InboundMessage {
  platform: IMPlatform;
  platformUid: string;     // 平台侧用户唯一 ID
  chatId: string;           // 会话 ID（DM 或群组）
  chatType: 'dm' | 'group';
  text: string;
  messageType: 'text' | 'voice' | 'image' | 'document' | 'sticker' | 'video' | 'location' | 'unknown';
  mediaUrls?: string[];     // 平台侧媒体 URL（需同步下载转存，URL 有时效性）
  replyToText?: string;     // 引用消息内容（附加到 Record metadata）
  raw: unknown;             // 平台原始事件对象
}

interface OutboundMessage {
  text: string;
  parseMode?: 'markdown' | 'html' | 'plain';
  replyButtons?: Array<{ label: string; payload: string }>;
}

interface SendResult {
  success: boolean;
  messageId?: string;
  error?: string;
}
```

### 用户绑定接口

```typescript
/** App 侧：生成绑定码 */
// POST /api/v1/im/binding/code
interface GenerateCodeRequest {
  platform: IMPlatform;
}
interface GenerateCodeResponse {
  code: string;          // 8 位绑定码
  expiresAt: string;     // ISO 8601
}

/** App 侧：查询绑定状态 */
// GET /api/v1/im/bindings
interface BindingListResponse {
  bindings: Array<{
    platform: IMPlatform;
    platformUid: string;
    boundAt: string;
  }>;
}

/** App 侧：解除绑定 */
// DELETE /api/v1/im/bindings/:platform
```

### 推送配置接口

```typescript
/** App 侧：推送偏好设置 */
// PUT /api/v1/im/push-preferences
interface PushPreferences {
  enabled: boolean;
  preferredPlatform: IMPlatform | null;
  briefingEnabled: boolean;
  reminderEnabled: boolean;
  level: 'all' | 'important' | 'none';
}
```

---

## 数据模型

### im_bindings 表
```sql
CREATE TABLE im_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform text NOT NULL,             -- 'telegram' | 'wechat_mp' | 'feishu' | ...
  platform_uid text NOT NULL,         -- 平台侧用户 ID
  platform_chat_id text,              -- DM 会话 ID（用于推送）
  bound_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (platform, platform_uid)     -- 一个平台账号只能绑定一个 V2Note 用户
);

-- RLS: 用户只能看到和操作自己的绑定
ALTER TABLE im_bindings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "users_own_bindings" ON im_bindings
  USING (user_id = auth.uid());
```

### im_binding_codes 表
```sql
-- 仅由 Gateway 服务端访问（IM Bot 验证时直接查询），不通过 Supabase Client SDK
CREATE TABLE im_binding_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  platform text NOT NULL,
  code text NOT NULL,
  expires_at timestamptz NOT NULL,
  used boolean DEFAULT false,
  created_at timestamptz DEFAULT now()
);
```

### im_push_preferences 表
```sql
CREATE TABLE im_push_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled boolean DEFAULT true,
  preferred_platform text,
  briefing_enabled boolean DEFAULT true,
  reminder_enabled boolean DEFAULT true,
  level text DEFAULT 'all'            -- 'all' | 'important' | 'none'
);
```

---

## 依赖

- `gateway/src/routes/auth.ts` — JWT 验证（App 侧 API 鉴权）
- `gateway/src/handlers/process.ts` — Layer 1-3 管线（IM 消息复用现有 Record 处理流程）
- `gateway/src/handlers/daily-loop.ts` — 简报生成，扩展推送渠道
- 各平台 Bot SDK：telegram-bot-api / 飞书 Open API / 钉钉 Open API 等

---

## Implementation Phases (实施阶段)

### Phase 1: 基础设施 + Telegram 适配器（MVP） ✅
- [x] 数据模型：im_bindings / im_binding_codes / im_push_preferences 表 + RLS
- [x] 适配器抽象层：IMAdapter 接口 + AdapterRegistry + IMMessageHandler
- [x] Telegram 适配器：Webhook 模式接入，支持文字/语音/图片
- [x] 绑定流程：App 生成码 → Telegram Bot 验证 → 建立绑定
- [x] 绑定码暴力破解防护：5 分钟内最多 5 次尝试（安全基础，不可延后）
- [x] 消息捕获：IM 消息 → InboundMessage → 创建 Record (source_context="im") → processEntry() 管线
- [x] 来源标记：SourceContext 扩展 `"im"`，Record metadata 携带 platform 信息
- [x] 基础限流：单用户 1 分钟 30 条消息上限（在 IMAdapter 层拦截）
- [x] App 设置页：IM 绑定管理 UI
- [x] `/todo` 命令解析（Phase 2 提前实现）

### Phase 2: 推送通道 + 命令系统
- [ ] 推送基础设施：简报推送 + 待办提醒推送到 IM
- [ ] 命令解析器：`/todo`、`/today`、`/ask` 等命令
- [ ] 快捷回复：待办提醒的 "done" 回复处理
- [ ] 推送偏好设置 UI

### Phase 3: 更多平台适配器
- [ ] 微信公众号适配器（被动回复 + 模板消息）
- [ ] 飞书适配器（机器人 Webhook + 事件订阅）
- [ ] 钉钉适配器（企业内部机器人）
- [ ] 适配器健康监控 + 降级逻辑

### Phase 4: 群组支持 + 高级功能
- [ ] 群组 @bot 消息处理 + 用户识别
- [ ] 对话模式（/ask 接入参谋 AI）
- [ ] 跨平台消息去重
- [ ] 消息 flooding 限流

---

## 与 Hermes Agent 的设计差异

| 维度 | Hermes Agent | V2Note IM Gateway |
|------|-------------|-------------------|
| **定位** | IM 是 AI Agent 的主界面 | IM 是轻量捕获入口 + 通知出口 |
| **会话模型** | 长上下文多轮对话 | 无状态/轻状态（发即存），仅 /ask 有上下文 |
| **用户模型** | 单用户 self-hosted | 多租户 SaaS，需严格隔离 |
| **流式输出** | 逐 token 编辑消息 | 不需要，回复是短确认文案 |
| **借鉴点** | BasePlatformAdapter 抽象、session key 构建、pairing 配对系统、消息标准化模型 | — |

## 备注

- 微信个人号（非公众号）没有官方 Bot API，不在本 spec 范围内
- 企业微信需要企业管理员授权，面向 B 端场景，优先级低于公众号
- 各平台 Bot 消息有不同的格式限制（Telegram Markdown / 飞书富文本 / 钉钉 Markdown），OutboundMessage 的 parseMode 需适配
- 语音消息处理复用现有 ASR 管线，但需先从平台下载音频文件并转为支持的格式
