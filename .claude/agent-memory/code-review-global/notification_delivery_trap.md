---
name: notification-delivery-trap
description: gateway 写 notification 表 ≠ 用户可见；前端通知中心只读 localStorage + v2note:notification 事件，需 proactive engine 的 WS 推送模式
metadata:
  type: project
---

V2Note 通知链路有一个隐蔽断层：`notificationRepo.create()` 只写 DB。前端 `features/notifications/hooks/use-notifications.ts` 的 NotificationCenter 只从 localStorage + `v2note:notification` window 事件读取（全仓库没有任何地方 dispatch 该事件）。既有通知（morning_briefing 等）能弹出是因为 `gateway/src/proactive/engine.ts` 在写库之外还 `ws.send("proactive.*")`，由 `features/proactive/components/nudge-toast.tsx` 转 toast。

**Why:** 2026-09-13 feedback-loop 审查发现 registerRelease 只写 notification 表，E2E 用 `GET /api/v1/notifications` 验证能过，但真实用户在 App 里永远看不到回访通知。且 NotificationCenter 的 `TYPE_CONFIG[item.type]` 对未知 type 返回 undefined，`config.icon` 会直接 TypeError 崩掉整个通知中心。

**How to apply:** 审查任何「给用户发通知」的改动时，必须同时检查三点：(1) 是否有 WS 推送（参照 proactive engine 模式）或前端是否有轮询/拉取；(2) `AppNotification["type"]` 联合类型是否包含新 type；(3) `TYPE_CONFIG` 是否有对应条目（缺了会运行时崩溃而非降级）。相关：[[project_gateway_test_baseline]]
