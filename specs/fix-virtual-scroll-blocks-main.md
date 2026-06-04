---
id: fix-virtual-scroll-blocks-main
title: "Fix: 虚拟滚动 wrap div 拦截主滚动导致日记列表无法手动滑动"
status: active
domain: ui
risk: medium
dependencies: []
backport: app-mobile-views-diary.md#日记列表
created: 2026-06-05
updated: 2026-06-05
---

# Fix: 虚拟滚动 wrap div 拦截主滚动导致日记列表无法手动滑动

## 概述

a6ca437（2026-04-23 引入虚拟滚动）在 NotesTimeline 中加入了
`<div ref={virtualParentRef} className="px-4 pt-2 pb-28 overflow-y-auto flex-1">`
作为 virtual list 的 scroll element。但其父级 `<main>` 不是 flex 容器（无 `flex` class），
`flex-1` 失效 → 该 div 高度 = 内容高度 = 22000+px → 自己不滚动。

同时它带 `overflow-y-auto` → 被浏览器认定为"滚动容器候选"
→ wheel / touchmove / scroll 事件被它消费，不冒泡到外层 `<main>`
→ `<main>` 上的 overflow-y-auto 永远不响应用户手势，用户无法上下滑动日记列表。

发现于：v0.3.2 模拟器测试，用户报告"主页完全无法上下滑动"（fix-coach-mark-block-scroll 的另一并发症状）。

## ⚠️ 写场景前必读：用户视角 vs 实现视角

场景 Given/When/Then 必须从用户视角写。

## 1. 主页可滑动

### 场景 1.1: 用户手指向上滑动日记列表

```
假设 (Given)  用户已登录，主页日记 tab 显示多条日记（超过 1 屏）
当   (When)   用户在日记列表区域向上滑动
那么 (Then)   列表跟随手势向上滚动，更下方的日记进入视野
并且 (And)    虚拟滚动正确渲染新出现的日记卡片（不出现空白）
```

### 场景 1.2: 用户手指向下滑（到顶部时）触发下拉刷新

```
假设 (Given)  日记列表已滚动到顶部（scrollTop=0）
当   (When)   用户继续向下下拉
那么 (Then)   下拉刷新指示器出现并响应阈值
并且 (And)    超过阈值松手后触发刷新
```

### 场景 1.3: 桌面滚轮也能滚动

```
假设 (Given)  用户在 PC/平板用鼠标滚轮（或键盘 Page Down）
当   (When)   用户向下滚动鼠标滚轮（或按 Page Down）
那么 (Then)   列表跟随滚动，新日记进入视野
```

## 2. 虚拟滚动 / 测量不破坏

### 场景 2.1: 虚拟滚动按滚动位置正确渲染窗口

```
假设 (Given)  列表共有 200 条日记
当   (When)   用户从顶部滚动到中部
那么 (Then)   中部范围的 ~10 条日记卡片渲染并显示真实内容
并且 (And)    顶部与底部的卡片被回收（不在 DOM 中保留）
```

### 场景 2.2: 切换 tab 后再切回保持滚动位置或重置

```
假设 (Given)  用户在日记 tab 滚到了某个位置
当   (When)   用户切到待办 tab 然后又切回日记
那么 (Then)   日记 tab 仍然可滚动（不卡在虚拟列表初始范围）
```

## 验收行为（E2E 锚点）

### 行为 1: 程序滚动 + 视觉滚动一致
1. 主页加载日记列表
2. 通过滚轮或触摸滑动让 main 滚动 500px
3. 视觉上不同日期的日记进入视野（不只是空白）

### 行为 2: 滚到底部
1. 持续滚动到底部
2. 出现最后一条日记
3. 不出现"卡死在中段"现象

## 边界条件

- [ ] 空列表（0 条日记）：不渲染虚拟容器，不阻塞 main 滚动
- [ ] 单条日记（不超过 1 屏）：main 不需要滚动也能正常显示
- [ ] 用户切换 tab 期间手势：不应触发未挂载 tab 的虚拟列表错误
- [ ] 下拉刷新与列表滚动竞争：scrollTop > 0 时下拉不响应（已在 use-pull-to-refresh 处理）
- [ ] 虚拟列表 `getScrollElement` 返回 null（mount 前的瞬间）：useVirtualizer 已支持 null fallback
- [ ] 屏幕旋转 / viewport resize：虚拟列表需要 remeasure

## 接口约定

### NotesTimeline 接收 scrollContainerRef 注入

```typescript
interface NotesTimelineProps {
  // 现有字段保持
  filter?: string;
  notebook?: string | null;
  // ... 其他
  /**
   * 外部滚动容器引用（一般是父级 <main>）。
   * 若提供 → 虚拟列表使用该元素作为 scroll element + 计算 scrollMargin。
   * 若不提供 → 回退到组件内部 wrap div（向后兼容；非 e2e/测试场景应总是提供）。
   */
  scrollContainerRef?: RefObject<HTMLElement | null>;
}
```

### useVirtualList 增加 scrollMargin 选项

```typescript
interface UseVirtualListOptions {
  count: number;
  estimateSize: number;
  overscan?: number;
  parentRef: RefObject<HTMLElement | null>;
  /**
   * 虚拟内容相对 scroll element 顶部的偏移（px）。
   * 当 scroll element 是外层容器（如 main），但虚拟项渲染在内层 wrap 时使用。
   */
  scrollMargin?: number;
  enabled?: boolean;
}
```

### 内层 wrap div 改造

```tsx
// before
<div ref={virtualParentRef} className="px-4 pt-2 pb-28 overflow-y-auto flex-1">

// after
<div ref={virtualParentRef} className="px-4 pt-2 pb-28">
```

去掉 `overflow-y-auto` 和 `flex-1`。该 div 仍作为虚拟项的"位置锚点"（virtualizer 把 items
绝对定位在它内部），但不再消费滚动事件。

### app/page.tsx 注入 mainScrollRef

```tsx
<NotesTimeline
  notebook={activeNotebook}
  wikiPageFilter={wikiPageFilter}
  scrollContainerRef={mainScrollRef}  // 新增：把 main 传给虚拟列表
  // ... 其他 props
/>
```

## 实施清单

- [ ] `shared/hooks/use-virtual-list.ts`：透传 `scrollMargin` 到 useVirtualizer
- [ ] `features/notes/components/notes-timeline.tsx`：
  - props 新增 `scrollContainerRef?: RefObject<HTMLElement | null>`
  - useVirtualList 的 parentRef 优先使用 scrollContainerRef
  - 测量 scrollMargin = virtualParentRef.current.offsetTop - scrollContainerRef.current.offsetTop（mount + resize 重测）
  - 移除内层 wrap 的 `overflow-y-auto flex-1`
- [ ] `app/page.tsx`：把 `scrollContainerRef={mainScrollRef}` 传给 NotesTimeline
- [ ] 单元测试：
  - `features/notes/components/notes-timeline.test.tsx`：追加 `regression: fix-virtual-scroll-blocks-main`，验证 scrollContainerRef 优先级 + wrap div 无 overflow-y-auto
- [ ] E2E：`e2e/fix-virtual-scroll-blocks-main.spec.ts`：滚动后验证新日记进入视野（best-effort，emulator touch 不可靠时降级断言 main.scrollTop 增长）

## 回归保护

describe 块标注：`'NotesTimeline scroll (regression: fix-virtual-scroll-blocks-main)'`。
