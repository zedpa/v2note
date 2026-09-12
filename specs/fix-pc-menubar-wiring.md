---
id: "fix-pc-menubar-wiring"
title: "Fix: PC 端 MenuBar 功能按钮未接线，点击无响应"
status: completed
domain: ui
risk: medium
dependencies: ["desktop-foundation.md"]
superseded_by: null
backport: desktop-foundation.md#场景 1.1
created: 2026-06-17
updated: 2026-06-17
---

# Fix: PC 端 MenuBar 功能按钮未接线，点击无响应

## 概述
PC 端顶栏 MenuBar 的功能按钮（搜索 / 语音 / 行动 / 回顾 / 设置）点击后只在控制台打印日志、不打开任何界面，因为 `pc-layout.tsx` 的 `handleAction` 是未实现的 TODO 占位。所幸这些功能对应的组件（全局搜索、行动面板、回顾、设置）都已存在，本 fix 把按钮接线到已有组件。同时补齐图标按钮缺失的无障碍标签。

## 复现条件
- 用户在 PC 端任意页面
- 点击顶栏「行动」「回顾」「设置」或搜索/语音图标按钮
- 现象：界面无任何变化，仅控制台打印 `[MenuBar action] xxx`

## 根因
- `components/layout/pc-layout.tsx:36-39` 的 `handleAction` 仅 `console.log`，注释为 `// TODO: wire up actions`
- MenuBar 定义了 5 个 action（components/layout/menu-bar.tsx）：搜索 / 语音 / 行动 / 回顾 / 设置
- 对应组件均已实现但未挂载：
  - 搜索 → `features/search/components/global-search.tsx`（GlobalSearch）
  - 行动 → `features/action-panel/components/action-panel.tsx`（ActionPanel）
  - 回顾 → `features/reviews/components/review-overlay.tsx`（ReviewOverlay）
  - 设置 → `features/settings/components/settings-editor.tsx`（SettingsEditor）
  - 语音 → 无 PC 专属组件，跳转写作页录音入口
- MenuBar 图标按钮（搜索/语音/设置）缺 `aria-label`，无障碍与可测试性差

## 1. MenuBar 功能接线

### 场景 1.1: 打开全局搜索
```
假设 (Given)  用户在 PC 端任意页面
当   (When)   用户点击顶栏搜索图标
那么 (Then)   弹出全局搜索框
并且 (And)    用户可在其中检索日记/主题/目标
```

### 场景 1.2: 打开回顾
```
假设 (Given)  用户在 PC 端任意页面
当   (When)   用户点击顶栏「回顾」按钮
那么 (Then)   弹出回顾界面，展示日/周/月回顾入口
```

### 场景 1.3: 打开行动面板
```
假设 (Given)  用户在 PC 端任意页面
当   (When)   用户点击顶栏「行动」按钮
那么 (Then)   弹出行动面板，显示当前行动与今日安排
```

### 场景 1.4: 打开设置
```
假设 (Given)  用户在 PC 端任意页面
当   (When)   用户点击顶栏「设置」按钮
那么 (Then)   弹出设置界面，可切换主题等选项
```

### 场景 1.5: 语音入口
```
假设 (Given)  用户在 PC 端任意页面
当   (When)   用户点击顶栏语音图标
那么 (Then)   进入写作页的录音入口
```

## 2. 异常与边界

### 场景 2.1: 打开后可关闭
```
假设 (Given)  用户已打开搜索/回顾/行动/设置任一面板
当   (When)   用户点击关闭或遮罩区域
那么 (Then)   面板关闭，回到原页面
并且 (And)    不残留遮罩或锁定滚动
```

### 场景 2.2: 同一时刻只开一个面板
```
假设 (Given)  用户已打开「回顾」面板
当   (When)   用户再点击「设置」
那么 (Then)   先关闭「回顾」，再打开「设置」（互斥，同一时刻仅一个面板）
并且 (And)    不出现两个面板错乱重叠
```

## 验收行为（E2E 锚点）

> 纯用户视角，用于生成独立 E2E 测试。

### 行为 1: 顶栏按钮均有响应
1. 用户登录后进入 PC 端页面
2. 用户依次点击「搜索」「行动」「回顾」「设置」
3. 每次点击都应弹出对应界面
4. 关闭后页面恢复正常

## 边界条件
- [ ] 面板打开/关闭状态正确切换
- [ ] 关闭后无遮罩残留、无滚动锁死
- [ ] 图标按钮均有 aria-label（搜索/语音/设置/行动/回顾）
- [ ] 窄窗口下面板布局不溢出

## 修复方案（实现参考，非场景）

在 `components/layout/pc-layout.tsx` 用 state 管理各面板开关，`handleAction` 按 action 分发：
```tsx
case "搜索": setSearchOpen(true); break;
case "回顾": setReviewOpen(true); break;
case "行动": setActionPanelOpen(true); break;
case "设置": setSettingsOpen(true); break;
case "语音": router.push("/write"); break;
```
并挂载 `<GlobalSearch>`、`<ReviewOverlay>`、`<ActionPanel>`、`<SettingsEditor>`，对接各自的 `isOpen/onClose` props（按组件实际签名适配）。MenuBar 图标按钮补 `aria-label`。

注意：ActionPanel 需要 `onTraverse/onReflect` 回调，PC 端可先传安全的默认实现（如关闭面板或跳转），不强求完整功能；SettingsEditor 中纯移动端选项（通知权限/悬浮气泡）在 PC 端可按需隐藏。

## 回归测试要求
- describe 块标注 `regression: fix-pc-menubar-wiring`
- 测试：渲染 PCLayout，模拟点击各 action，断言对应面板打开（出现可识别文本/role）

## 依赖
- desktop-foundation.md（PC 布局规划）
- 已有组件：GlobalSearch / ActionPanel / ReviewOverlay / SettingsEditor

## Implementation Phases (实施阶段)
- [ ] Phase 0: 核实 4 个目标组件的实际 props 签名（isOpen/onClose 命名、ActionPanel 必填回调清单）
- [ ] Phase 1: handleAction 接线 + 挂载面板组件（互斥单面板）
- [ ] Phase 2: 补 aria-label
- [ ] Phase 3: 回归测试 + E2E

## 备注
- desktop-foundation (130) 规划了 Cmd+K 命令面板，但未覆盖 MenuBar 5 action 接线；本 fix 是 PC 临时布局的功能补完
- 「语音」PC 专属体验后续可单独规划，本 fix 先跳转写作页保证可用
