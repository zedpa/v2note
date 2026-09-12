---
name: device-id-todo-residuals
description: device_id 写入 todo 表的残留点（fix-todo-device-id-residual 之外仍存在的）
metadata:
  type: project
---

fix-todo-device-id-residual（migration 077）清理了 spec 列出的 6 处 device_id 残留并 DROP 了 todo/notification 对 device 表的 NOT NULL + 外键约束。但仍有 **未纳入该 spec scope** 的 todo 表 device_id 写入点存在：

- `gateway/src/db/repositories/todo.ts` 的 `createGoalAsTodo`（参数 `device_id` 仍 required，INSERT 仍写 device_id 列）和 `createWithDedup`（required `device_id`，透传给 createGoalAsTodo）
- `gateway/src/routes/goals.ts:49` 传 `device_id: userId`
- AI 工具定义 `tools/definitions/create-goal.ts`、`create-todo.ts`、`confirm.ts` 传 `device_id: ctx.deviceId`

**Why:** 077 已 DROP `todo_device_id_fkey`，这些写入不再触发外键错误（悬空 device_id 值可接受），所以未在本 fix 中处理——属于 spec scope 之外。

**How to apply:** 若后续要彻底移除 todo.device_id 列，需先清理上述写入点，把 `createGoalAsTodo`/`createWithDedup` 的 `device_id` 改为可选并停止 INSERT 该列，再 DROP COLUMN。
