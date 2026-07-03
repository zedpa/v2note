---
id: "fix-timeline-capture-placeholder"
title: "Fix: 时间线缺少「同步中」占位卡片 — 离线捕获在时间线不可见"
status: completed
domain: ui
risk: medium
dependencies: ["fix-gateway-url-mismatch.md", "fix-cold-resume-silent-loss.md"]
superseded_by: null
backport: fix-gateway-url-mismatch.md#场景 1.3
created: 2026-07-03
updated: 2026-07-03
---

# Fix: 时间线缺少「同步中」占位卡片 — 离线捕获在时间线不可见

## 概述

同步通道异常（或离线）时，用户录音/写日记会落地本地 captureStore 队列，但**日记时间线上什么都不显示**——用户误以为内容丢失。fix-gateway-url-mismatch 场景 1.3 与 E2E 行为 2 早已定义该验收（「时间线在 1 秒内出现一条带同步中小圆点的卡片」），但从未实现：`features/notes` 没有任何 captureStore 引用，`data-testid="capture-syncing-indicator"` 只存在于 E2E 测试中。

## Bug 现象

- E2E 行为 2 长期红（`capture-syncing-indicator` element not found），行为 3/4 被 serial 链阻塞
- 实际用户影响：断网/通道异常期间的日记捕获在 UI 上完全不可见，直到同步成功后从服务端拉回

## 根因

fix-cold-resume-silent-loss 只在**聊天气泡**上实现了 syncStatus 指示（`components/sync/sync-status-indicator.tsx`，仅 `chat-bubble.tsx` 使用）；日记时间线的对应实现被遗漏。captureStore 亦无变更通知机制，时间线无从感知本地队列。

## 修复方案

1. 新增 `features/notes/hooks/use-pending-captures.ts`：
   - 读取 captureStore 中 `kind="diary"` 且 `syncStatus != "synced"` 的条目
   - 刷新时机：挂载时、`capture:created` 窗口事件、存在 pending 条目期间轻量轮询（3 秒）；无 pending 时停止轮询
2. 新增 `features/notes/components/capture-placeholder-card.tsx`：
   - 渲染捕获文本（语音无文本时显示「语音记录」占位文案）+ 复用共享组件 `SyncStatusIndicator`（禁止另造指示器，见 docs/pitfalls/shared-components.md）
   - 卡片根元素 `data-testid="capture-syncing-indicator"`（与既有 E2E 行为 2 锚点一致）
   - `failed` 状态复用 SyncStatusIndicator 的重试/删除交互（retryCapture / captureStore.delete）
3. `notes-timeline.tsx`：在时间线列表顶部（最新位置）渲染占位卡片区
4. 同步成功后：条目 syncStatus 变为 synced，轮询将其移出占位区；真实日记卡片由时间线既有刷新机制带回（不做乐观替换，保持改动最小）

## 1. 时间线占位卡片

### 场景 1.1: 通道异常时捕获立即可见
```
假设 (Given)  同步通道异常（告警条幅显示中），用户在时间线页
当   (When)   用户完成一次录音或文字日记捕获
那么 (Then)   时间线顶部 1 秒内出现该内容的占位卡片，带「同步中」指示
并且 (And)    刷新/重启 App 后占位卡片仍在（本地持久化）
```

### 场景 1.2: 同步成功后占位卡片让位于真实日记
```
假设 (Given)  时间线上有「同步中」占位卡片
当   (When)   同步通道恢复且后台推送成功
那么 (Then)   占位卡片在数秒内消失
并且 (And)    时间线刷新后出现对应的正常日记卡片
```

### 场景 2.1: 异常处理 — 同步多次失败
```
假设 (Given)  某条捕获重试超过 5 次仍失败
当   (When)   用户查看时间线
那么 (Then)   该占位卡片显示「同步失败」状态与重试入口，并提供删除入口
并且 (And)    点击重试后恢复「同步中」指示
```

> 阈值以共享组件 `SyncStatusIndicator` 的 `RETRY_THRESHOLD=5` 为准（复用共享组件优先于
> 本 spec 初稿的「3 次」描述）。failed 且 retryCount < 5 的条目：卡片可见但不显示状态
> 指示（共享组件「少打扰」契约的既定行为）。

## 验收行为（E2E 锚点）

> **既有 E2E `e2e/fix-gateway-url-mismatch.spec.ts` 行为 2 就是本 fix 的验收测试**（写于实现之前，
> 断言 `[data-testid="capture-syncing-indicator"]` 出现并在重启后保留），不新增 E2E 文件。
> 本 fix 完成后行为 2 应转绿，行为 3/4 随 serial 链解除阻塞。

### 行为 1: 见 fix-gateway-url-mismatch.md 行为 2（复用）
1. 通道异常状态下创建一条日记捕获
2. 时间线出现带「同步中」指示的占位卡片
3. 重启后占位卡片仍在

## 边界条件
- [ ] 语音捕获无转写文本 → 占位文案「语音记录」
- [ ] pending 为空时不渲染占位区、不轮询
- [ ] chat_user_msg / todo_free_text 类型的捕获不出现在日记时间线
- [ ] 多条 pending 按创建时间倒序排列
- [ ] 归档/删除中的时间线筛选态（wikiPageFilter/notebook）下占位卡片仍显示（本地条目无归属，不参与筛选）
- [x] 账号隔离：同设备多账号切换时，只显示 userId=null（游客待归属）或 userId=当前用户的条目，上一账号的未同步内容不得泄露（Phase3 审查发现并修复）
- [x] 仅本地 pending、无服务端日记时：不渲染空态插画，只渲染占位区（实现时发现的空态兜底）
- [x] `capture:created` 事件由 `captureStore.create()` 内部派发（单一信号源；此前无任何生产路径派发，靠各入口自行补发会多路径分裂）

## 影响文件
- `features/notes/hooks/use-pending-captures.ts`（新建）
- `features/notes/components/capture-placeholder-card.tsx`（新建）
- `features/notes/components/notes-timeline.tsx`
- 单元测试：`use-pending-captures.test.ts` + `capture-placeholder-card.test.tsx`，describe 标注 `regression: fix-timeline-capture-placeholder`
