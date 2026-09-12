---
name: identity-migration-residuals
description: device_id→user_id 身份迁移在 todo 链路的遗漏点与隐藏残留
metadata:
  type: project
---

device_id→user_id 身份迁移（fix-remove-device-id / fix-device-id-cleanup）遗漏了 todo 链路。

**Why:** migration 044 清理了 user_profile/notebook/soul/skill_config/ai_diary 五张表的 device_id 身份约束，但**漏了 todo 表**。todo.device_id 仍是 NOT NULL + FK→device(id)（来自 034_todo_ownership.sql）。新模型下 record.device_id 为 null，代码回退用 user_id 充当 device_id，而 device 表无此记录 → todo_device_id_fkey 外键失败，待办无法落库。

**How to apply:** 审查 fix-todo-device-id-residual 时，除 spec 列的 6 处代码（todo-projector:126-138、wiki-compiler:723-738、goal-page-factory:37、process:295、ai-diary-stage:42/61/91），还要查 spec **漏掉的隐藏残留**：
- `gateway/src/lib/event-bus.ts` 的 `TodoCreatedEvent.deviceId`（:8）是 required 字段
- `gateway/src/cognitive/todo-projector.ts:164` 在 emit 时仍传 `deviceId`
- 但 index.ts:265 的 todo.created 消费者**只用 evt.userId 路由**（:267），deviceId 是死字段——可一并清除 interface 字段 + emit。
- 参考 066_record_device_id_nullable.sql：它只 DROP NOT NULL 但**保留了 FK**。本 fix 同时 DROP FK 更彻底，方向正确。
