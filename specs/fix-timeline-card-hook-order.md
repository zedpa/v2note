---
id: fix-timeline-card-hook-order
title: "Fix: TimelineCard early return 之后还有 hook 调用导致 React 顺序错乱"
status: active
domain: ui
risk: low
dependencies: []
backport: app-mobile-views-diary.md#日记卡片渲染
created: 2026-06-06
updated: 2026-06-06
---

# Fix: TimelineCard early return 之后还有 hook 调用导致 React 顺序错乱

## 概述

`features/notes/components/notes-timeline.tsx` 的 `TimelineCard` 函数组件结构：

```
useState × 5 / useEffect × N / useCallback × N / useState × N （hooks 1..46）
if (note.status === "failed")        return (...);
if (note.status === "pending_retry")  return (...);
if (isProcessing)                     return (...);
const cachedImage = useCachedImage(...);  // ← hook 47
const [editing] = useState(...);          // ← 更多 hook
return <主卡片渲染>;
```

任何时候 `note.status` 在 `failed | pending_retry | completed` 之间切换：
- failed/pending_retry 分支 → 46 hooks
- completed 分支 → 47+ hooks
- React 检测到 hook 顺序变化 → 抛 "Rendered fewer hooks than expected"

今天 migration 075 修了 DB 约束后，原来卡在 `pending_retry` 的 record 终于流转到 `completed`，触发此报错。

## ⚠️ 用户视角

### 场景 1.1: 录音从 pending_retry 流转到 completed 不崩

```
假设 (Given)  时间线上有一条 status=pending_retry 的录音卡片正在渲染
当   (When)   后台 sync 成功，server 把这条 record 状态改为 completed，UI 收到新状态
那么 (Then)   该卡片平滑切换为完成状态卡片（带 transcript / summary / 媒体）
并且 (And)    不报 React 错误（控制台无 "Rendered fewer hooks" 错误）
并且 (And)    用户能继续滚动 / 点击其他卡片
```

### 场景 1.2: 三种状态卡片首次渲染都正常

```
假设 (Given)  时间线包含 failed / pending_retry / processing / completed 四类 record
当   (When)   用户打开主页
那么 (Then)   每类卡片都按预期布局渲染
并且 (And)    切换 tab 后切回，列表保持稳定无报错
```

## 验收行为（E2E 锚点）

### 行为 1: 状态切换不崩
1. 制造一条 status=pending_retry 的本地 record（通过 captureStore 直接写入）
2. 时间线渲染该卡片
3. 通过测试钩子把该 record 状态切到 "completed"
4. 卡片重新渲染为完成态
5. 控制台无 React error

## 边界条件

- [ ] failed → pending_retry：两条早 return 路径之间切换，hook 数仍稳定（都是 46）
- [ ] pending_retry → completed：从早 return 路径切到完整渲染（这是当前报错路径）
- [ ] processing → completed：同上
- [ ] completed → failed（罕见）：从完整渲染切到早 return，hook 数减少 → 同样报错（修复后不会）

## 修复策略

**原则**：所有 hook 必须在所有 early return **之前**调用。

把 `useCachedImage` + 其后的 useState/useCallback/useEffect 全部提到 3 个 `if (...) return` 之前。`isImage` / `isFile` / `displaySrc` 等纯计算可以保持原位（这些不是 hook）。

具体改动（只动 hook 顺序，**不改业务逻辑**）：
- `const cachedImage = useCachedImage(isImage ? note.id : null, isImage ? note.file_url : null);` → 提到 line 573 之前
- 同一区块下其他 hook 顺次提上去

为避免计算 `isImage` 依赖 `note` 后才能调 useCachedImage，先在最上方定义 `isImage`（纯表达式），然后 useCachedImage 接受可能的 `null`（内部已支持）。

## 实施清单

- [ ] `features/notes/components/notes-timeline.tsx`：在 TimelineCard 内，把 useCachedImage 提到 3 个 early return 之前
- [ ] 单元测试：`features/notes/components/__tests__/timeline-card-status-switch.test.tsx`（新增，描述 `regression: fix-timeline-card-hook-order`）
  - `should_not_throw_when_status_switches_from_pending_retry_to_completed`
  - `should_render_with_same_hook_count_across_all_status_branches`（snapshot useState/useEffect call count）
- [ ] 不修改 E2E（视觉测试由现有 timeline 测覆盖）

## 回归保护

describe 标注：`'TimelineCard hook order (regression: fix-timeline-card-hook-order)'`。
