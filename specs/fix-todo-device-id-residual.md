---
id: "fix-todo-device-id-residual"
title: "Fix: todo 写入 device_id 外键残留导致待办无法创建"
status: completed
domain: infra
risk: high
dependencies: ["fix-remove-device-id.md", "fix-device-id-cleanup.md", "todo-core.md"]
superseded_by: null
backport: todo-core.md#场景 1.1
created: 2026-06-17
updated: 2026-06-17
---

# Fix: todo 写入 device_id 外键残留导致待办无法创建

## 概述
项目已全面迁移到 user_id 身份模型（fix-remove-device-id、fix-device-id-cleanup），但 todo 表的 `device_id` 列及其外键约束在迁移时被遗漏，且认知层多处代码仍在构造 device_id 并写入。当 record.device_id 为 null（新模型常态）时，代码回退用 user_id 充当 device_id，而 device 表无此记录，触发外键约束失败，AI 提取出的待办无法落库。本 fix 彻底清除 todo 链路的 device_id 残留，并一并处理同根因的 notification 表残留（proactive 通知因 device_id NOT NULL 无法持久化）。

## 复现条件
- 用户提交一条含待办意图的日记，如「周五前完成报告」
- 后端 digest 管线提取出待办并尝试写入
- 后端日志：`insert or update on table "todo" violates foreign key constraint "todo_device_id_fkey"`，detail：`Key (device_id)=(<user_id>) is not present in table "device"`
- 结果：待办未创建，用户在待办列表看不到该条目

## 根因
1. **Migration 遗漏**：`044_identity_cleanup.sql` 清理了 notebook/soul/ai_diary 等表的身份字段，但遗漏了 todo 表。todo.device_id 仍为 `NOT NULL` 且保留外键 `todo_device_id_fkey REFERENCES device(id)`（来自 034_todo_ownership.sql）
2. **代码残留**（6 处仍构造/写入 device_id）：
   - `gateway/src/cognitive/todo-projector.ts:126-138` — `let deviceId = uid; if (rec?.device_id) deviceId = rec.device_id;` 后写入 todo
   - `gateway/src/cognitive/wiki-compiler.ts:723-738` — raw SQL 查 record.device_id 回退 userId 后写 todo
   - `gateway/src/db/repositories/goal-page-factory.ts:37` — 直接 `device_id: userId`
   - `gateway/src/handlers/process.ts:295` — 写入 `payload.deviceId`
   - `gateway/src/cognitive/ai-diary-stage.ts:42,61,91`（+ getDeviceId 138-148）— 同模式写 record.device_id（关联问题，一并清理）
3. **事件层死字段**：`gateway/src/lib/event-bus.ts:8` 的 `TodoCreatedEvent.deviceId` 是 required，`todo-projector.ts:164` emit 时仍传 deviceId，但消费者 `index.ts:265-267` 只读 `evt.userId` —— deviceId 是死字段，删 projector 的 deviceId 构造会导致 :164 TS 编译失败，必须连同事件字段一并清除
4. **notification 表同类残留**（Playwright 测试新发现）：`supabase/migrations/032_notifications.sql:4` 的 `notification.device_id UUID NOT NULL REFERENCES device(id)` 同样被 044 遗漏；`gateway/src/db/repositories/notification.ts:89` 的 INSERT 及 :33/:49/:111 查询仍以 device_id 为键；proactive persistNotification（engine.ts:637/661）写入时 device_id 为 null，触发 `null value in column "device_id" of relation "notification" violates not-null constraint`，导致通知无法持久化（仅 warn 不中断）
5. device 表已是事实死表（无业务代码主动插入），device_id 不再承载用户身份

## 1. 待办自动创建

### 场景 1.1: 提交含待办意图的日记
```
假设 (Given)  用户已登录，账号下 record 的 device_id 为空（新身份模型）
当   (When)   用户提交日记「周五前完成季度报告」
那么 (Then)   后端成功创建一条待办「完成季度报告」
并且 (And)    后端日志不出现 todo_device_id_fkey 外键错误
并且 (And)    用户在待办列表能看到该待办
```

### 场景 1.2: 知识页编译时同步目标待办
```
假设 (Given)  某知识页触发编译，需要同步目标关联的待办
当   (When)   后端执行知识页编译的目标同步
那么 (Then)   相关待办成功创建或更新
并且 (And)    过程不因 device 外键失败而中断
```

## 2. 异常与边界

### 场景 2.1: 历史 record 仍带 device_id
```
假设 (Given)  存在迁移前创建、device_id 非空的老 record
当   (When)   用户对该老 record 触发待办提取
那么 (Then)   待办仍能成功创建
并且 (And)    不依赖 device 表是否存在对应记录
```

## 验收行为（E2E 锚点）

> 纯用户视角，用于生成独立 E2E 测试。

### 行为 1: 待办从日记中成功提取入库
1. 用户在写作页提交一条含明确待办的日记（如「明天下午3点开会」）
2. 等待后端处理完成
3. 用户打开待办列表
4. 待办列表应出现对应的待办条目

## 边界条件
- [ ] record.device_id 为 null（新模型常态）
- [ ] record.device_id 非空（历史数据）
- [ ] device 表中无对应记录
- [ ] 去重路径（dedupCreate）不写 device_id
- [ ] 多入口创建待办（projector / wiki-compiler / goal-page-factory / process handler）一致不写 device_id
- [ ] 存量 todo 行的 device_id 悬空值：DROP FK 后保留原值，不 backfill 为 null（可接受，仅解约束）
- [ ] TodoCreatedEvent.deviceId 字段删除后无 TS 编译错误，事件消费者（index.ts）行为不变
- [ ] notification 持久化不再因 device_id NOT NULL 失败（proactive 推送通知能落库，按 user_id 查询）

## 修复方案（实现参考，非场景）

### Migration（新编号紧跟最新，077）
```sql
-- todo
ALTER TABLE todo ALTER COLUMN device_id DROP NOT NULL;
ALTER TABLE todo DROP CONSTRAINT IF EXISTS todo_device_id_fkey;
-- notification（同类遗漏）
ALTER TABLE notification ALTER COLUMN device_id DROP NOT NULL;
ALTER TABLE notification DROP CONSTRAINT IF EXISTS notification_device_id_fkey;
```
对齐 044_identity_cleanup 的设计意图与 066_record_device_id_nullable。

### 代码清理（停止构造/写入 device_id）
- `todo-projector.ts:126-138`：删除 deviceId 构造与 `device_id` 字段，仅传 `user_id`
- `wiki-compiler.ts:723-738`：删除查 device_id 的 raw SQL 与字段
- `goal-page-factory.ts:37`：删除 `device_id: userId`
- `process.ts:295`：不再写 `device_id`
- `ai-diary-stage.ts:42,61,91`：删除 getDeviceId（138-148）及 record 写入的 device_id 字段
- `event-bus.ts:8`：从 `TodoCreatedEvent` 删除 `deviceId` 字段；`todo-projector.ts:164` emit 处一并删除（消费者 index.ts 无需改，本就只读 userId）
- `notification.ts`：INSERT（:89）不再写 device_id；查询（:33/:49/:111）改用 user_id 为键；`engine.ts` persistNotification 调用相应去除 deviceId 依赖（确认 notification 表有 user_id 列可用）
- 确认 `todoRepo.create/dedupCreate` 的 device_id 为可选且调用方均不传

## 回归测试要求
- describe 块标注 `regression: fix-todo-device-id-residual`
- 测试：以 device_id 为 null 的 record 调用 projectIntendStrike，断言 todo 创建成功且未写 device_id；模拟 user_id 不在 device 表时不报外键错误

## 依赖
- fix-remove-device-id.md / fix-device-id-cleanup.md（身份迁移主线）
- todo-core.md（待办创建契约）
- 新 migration

## Implementation Phases (实施阶段)
- [ ] Phase 1: 新建 migration（drop NOT NULL + drop 外键）
- [ ] Phase 2: 清理 6 处代码残留
- [ ] Phase 3: 回归测试 + 全量验证（覆盖各待办创建入口）

## 备注
- 这是 fix-remove-device-id「全面清除 deviceId」的补完——当时明确遗留了认知层（cognitive/）未清理
- device 表本身是否 DROP 不在本 fix 范围（保留为可选元数据），仅解除 todo 对它的强依赖
