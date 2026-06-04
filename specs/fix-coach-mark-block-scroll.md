---
id: fix-coach-mark-block-scroll
title: "Fix: CoachMark 全屏点击层拦截垂直滑动 + 老用户升级误触发"
status: active
domain: ui
risk: medium
dependencies: ["fix-onboarding-old-account.md"]
backport: fix-onboarding-step2-guide.md#S5
created: 2026-06-04
updated: 2026-06-04
---

# Fix: CoachMark 全屏点击层拦截垂直滑动 + 老用户升级误触发

## 概述

老用户升级到 v0.3.x 后进入主页，发现：
- **完全无法上下滑动日记列表**（左右切换 tab 和下拉刷新仍能工作）
- **触发了点击引导（CoachMark）**，但他们早就完成过 onboarding

两个症状根因相关：CoachMark 的全屏点击层（`position: fixed; inset: 0; cursor: pointer`）覆盖整屏并消费 touchmove，导致垂直 scroll 失效；而老用户被错误展示这层，是因为 `localStorage` 里有 `onboarded:USERID=true` 但没有 `guide-done:USERID=true`（guide-done key 是 CoachMark 系统后引入的）。

**与 `fix-onboarding-old-account` 的关系**：那个 fix 修了"老用户不显示 OnboardingSeed"，但没碰 CoachMark 的 `guide-done` 残留分支。本 fix 是其 sub-fix，补齐 CoachMark 路径。

修复目标：
1. **CoachMark overlay 不再阻塞垂直 scroll**（即使引导期间用户也能滚动页面）
2. **CoachMark 加跳过按钮**（让用户能立即关掉，不必逐步点完）
3. **老用户升级路径自动 mark guide-done**（onboarded=true 时默认不强弹 CoachMark，永久不再弹）

## ⚠️ 写场景前必读：用户视角 vs 实现视角

场景 Given/When/Then 必须从用户视角写。When 以用户可执行动作起手；Then 描述用户可见结果，不出现 API/字段/状态机术语。

## 1. CoachMark 不阻塞页面滑动

### 场景 1.1: 引导显示期间也能上下滑动

```
假设 (Given)  CoachMark 引导遮罩正在显示
当   (When)   用户在屏幕上向上滑动
那么 (Then)   日记列表跟随手势向上滚动
并且 (And)    引导遮罩与 spotlight 高亮区跟随 scroll 重新计算位置（已有行为，不改）
```

### 场景 1.2: 引导显示期间能下拉刷新

```
假设 (Given)  CoachMark 引导遮罩正在显示
当   (When)   用户从顶部下拉
那么 (Then)   下拉刷新指示器正常出现
并且 (And)    刷新完成后引导遮罩仍在
```

### 场景 1.3: 单击遮罩仍然前进到下一步

```
假设 (Given)  CoachMark 引导遮罩正在显示第 1 步
当   (When)   用户在遮罩上点击一次（无滑动，位移 ≤ 10px）
那么 (Then)   引导前进到第 2 步
并且 (And)    spotlight 移动到下一个高亮目标
```

### 场景 1.4: 滑动手势不会被误判为点击

```
假设 (Given)  CoachMark 引导遮罩正在显示
当   (When)   用户在遮罩上做明确的滑动手势（位移 > 10px）
那么 (Then)   引导**不**前进
并且 (And)    页面跟随滑动滚动
```

### 场景 1.5: 横向滑动期间也能切 tab

```
假设 (Given)  CoachMark 引导遮罩正在显示
当   (When)   用户在屏幕上向左/右明确滑动
那么 (Then)   顶栏 tab 跟随手势切换（与现状保持一致）
并且 (And)    引导不前进
```

## 2. CoachMark 跳过按钮

### 场景 2.1: 跳过按钮位置与样式

```
假设 (Given)  CoachMark 引导遮罩正在显示任意一步
当   (When)   用户打开主页
那么 (Then)   屏幕右上角出现一个「跳过」文字按钮
并且 (And)    按钮在引导遮罩之上，颜色为浅灰白以便在深色遮罩上可读
并且 (And)    按钮在 mount 第一帧即可点（无延迟出现）
```

### 场景 2.2: 点击跳过立即关闭引导

```
假设 (Given)  CoachMark 引导遮罩正在显示第 1 步
当   (When)   用户点击右上角的「跳过」按钮
那么 (Then)   引导立即整体消失（不前进、不逐步过完）
并且 (And)    本次升级以后永久不再弹出（除非未来新增重看入口）
并且 (And)    点击事件不会冒泡到遮罩触发"前进一步"
```

## 3. 老用户升级路径不强弹引导

### 场景 3.1: 已完成 onboarding 的老用户首次升级

```
假设 (Given)  用户之前完成过 onboarding（本地 onboarded=true），但从未见过 CoachMark（无 guide-done 标记）
当   (When)   用户升级到含 CoachMark 修复后的版本并打开 App
那么 (Then)   主页不显示 CoachMark 引导遮罩
并且 (And)    主页可以正常上下滑动日记列表
并且 (And)    本地写入 guide-done 标记，下次重启不再判断
```

### 场景 3.2: 真正的新用户正常触发引导

```
假设 (Given)  新注册用户首次登录，刚完成 OnboardingSeed 名字输入
当   (When)   用户进入主界面
那么 (Then)   CoachMark 引导遮罩正常显示
并且 (And)    用户能滑动页面（场景 1.1 保护）
并且 (And)    用户能跳过（场景 2.2 保护）
```

## 4. 异常处理

### 场景 4.1: 引导目标元素未找到

```
假设 (Given)  CoachMark 某一步的目标元素由于路由切换 / 动态加载暂时不在 DOM
当   (When)   打开主页触发引导初始化
那么 (Then)   重试机制（最多 3 次，间隔 500ms）尝试找到
并且 (And)    仍找不到则跳过当前步骤（已有行为，不改）
并且 (And)    用户可以继续滑动页面（不阻塞）
```

### 场景 4.2: 引导期间用户切路由 / 进入后台

```
假设 (Given)  CoachMark 正在显示某一步
当   (When)   用户切换到设置页或 App 进入后台，然后再回到主页 / 前台
那么 (Then)   CoachMark 仍存在，并自动重新计算 spotlight 位置或跳过当前步骤
并且 (And)    用户能继续滑动页面
并且 (And)    "跳过"按钮仍可点
```

## 验收行为（E2E 锚点）

> 以下行为以用户操作路径表达，用于生成 E2E 测试。
> **测试分工**：核心断言以单元测试为准（@testing-library/user-event pointer API 可控）；E2E 仅做端到端 smoke，若 Playwright 触摸事件在 Android WebView 模拟不稳定，可降级为只跑 desktop chromium 的 touchscreen emulation。

### 行为 1: 老用户升级后能正常滑动
1. 用户登录已有账号，本地有 `v2note:onboarded:<uid>=true` 但无 `v2note:guide-done:<uid>`
2. 用户打开主页
3. 主页不出现 CoachMark 遮罩
4. 用户向上滑动 → 时间线滚动展示更多日记
5. 本地新写入 `v2note:guide-done:<uid>=true`

### 行为 2: 新用户引导期间仍能滑动 + 能跳过
1. 全新用户完成 OnboardingSeed 后进入主界面
2. CoachMark 遮罩出现
3. 用户向上滑动屏幕 → 时间线跟随滚动
4. 用户点击右上角「跳过」按钮 → CoachMark 整体消失
5. 用户重启 App → CoachMark 不再出现

### 行为 3: 引导点击前进逻辑不被滑动破坏
1. CoachMark 正在显示第 1 步
2. 用户在遮罩区域点击一次（位移 ≤ 10px）→ 前进到第 2 步
3. 用户在遮罩区域明确滑动（位移 > 10px）→ 引导**不**前进，页面跟随滚动

## 边界条件

- [ ] 横向滑动（tab 切换 / 切日期）：场景 1.5 已覆盖
- [ ] 长按某张卡片打开菜单：CoachMark 显示时**允许**长按（不阻塞用户）
- [ ] 遮罩动画期间用户立即跳过：跳过按钮必须从 mount 第一帧就可点
- [ ] 老用户没有 `onboarded:<uid>` key（auth 未恢复完成）：暂不触发任何写入，等下一次 effect 重新判断
- [ ] 老用户写 `guide-done` 仅在已登录且 user.id 已加载时执行；未登录或 user.id 为空时不写
- [ ] iOS / Android 浏览器对 `touch-action: pan-y` 实现差异：以滑动顺畅为准，必要时辅以 pointer 事件
- [ ] 老 Android WebView 不支持 `env(safe-area-inset-top)`：跳过按钮样式使用 `top: max(env(safe-area-inset-top, 0px) + 16px, 16px)`，提供 fallback
- [ ] 跳过按钮跨账号：写入 key 用 `v2note:guide-done:<uid>`，不跨账号污染
- [ ] CoachMark 文案中含 i18n 时「跳过」字符串可替换为对应翻译
- [ ] **版本演进策略不在本 fix 范围**：未来引导内容大版本更新（新增 step）需要让老用户重看，可考虑 `guide-done-v2:<uid>` 命名空间或新建 settings「重看引导」入口（另起 fix spec）。本 fix 仅承诺"修后老用户永久不再弹当前版本 CoachMark"
- [ ] 引导期间 token 过期弹登录页：登录页 z-index 应高于 CoachMark（10000+ vs 9998-10001），已有行为不修

## 接口约定

### overlay 改造思路（推荐方案 B）

当前 `components/coach-mark.tsx:152` 的全屏遮罩：
```tsx
<div onClick={handleClick} style={{ position: "fixed", inset: 0, zIndex: 9998, cursor: "pointer" }} />
```

**方案 B：touchmove 位移阈值判定**

实现约束（必读）：
- **必须使用 React `onTouchStart / onTouchMove / onTouchEnd` JSX prop**（默认 passive），**不得** 用 `addEventListener` 加 `{ passive: false }`
- **handler 内禁止调用 `preventDefault()`**——保留 native scroll 行为
- 阈值判定规则：
  - touchstart 时记录 `startX, startY = touches[0].clientX, clientY`
  - touchmove 期间持续计算 `dx = |currentX - startX|, dy = |currentY - startY|`
  - 任意一次 touchmove 时 `max(dx, dy) > 10`，标记为 `swiped = true`
  - touchend 时若 `swiped=false` → 触发 `handleClick`（前进一步）；若 `swiped=true` → 不触发
- 阈值参考依据：iOS UIScrollView hit-test 容差约 10pt；Android `ViewConfiguration.touchSlop` 默认约 8px。实测若仍误判可调到 8px

### 跳过按钮锚点

- 渲染位置：`position: fixed; top: max(env(safe-area-inset-top, 0px) + 16px, 16px); right: 16px; z-index: 10001`
- DOM 锚点：`[data-testid="coach-mark-skip-btn"]`
- 点击 handler：等价于直接调 `onComplete()`
- **必须独立于 overlay 渲染**（不作为 overlay 子节点），或点击 handler 必须 `e.stopPropagation()`——否则 onComplete 后 overlay handleClick 仍会触发，可能引发 React state update on unmounted warning

### 老用户判定（app/page.tsx）

`app/page.tsx` 第 200-204 行的 onboarding 检查：
```tsx
if (localStorage.getItem(key) === "true") {
  if (localStorage.getItem(`v2note:guide-done:${user.id}`) !== "true") {
    setShowGuide(true);  // ← 改为：默认 mark as done，不强弹
  }
  return;
}
```

改造方向：
- 进入此分支时，**写入 `v2note:guide-done:<uid>=true` 并不 `setShowGuide(true)`**
- 写入前置条件：`loggedIn && user?.id`（已在 effect 顶部守护）
- 建议抽出纯函数 `markGuideDoneIfOldUser(userId, storage)` 便于单测，避免渲染整个 page.tsx

## 实施清单

- [ ] `components/coach-mark.tsx`：
  - 全屏 overlay 改为方案 B（onTouchStart/Move/End + 10px max-axis 阈值）
  - 新增「跳过」按钮 + `data-testid="coach-mark-skip-btn"`
  - 跳过按钮独立于 overlay，或 `onClick={(e) => { e.stopPropagation(); onComplete(); }}`
  - 跳过按钮样式 `top: max(env(safe-area-inset-top, 0px) + 16px, 16px)`
- [ ] `app/page.tsx` 或抽出的 helper：
  - 老用户分支：默认 `localStorage.setItem("v2note:guide-done:<uid>", "true")` 并不 `setShowGuide(true)`
  - 抽出 `markGuideDoneIfOldUser(userId, storage)` 纯函数（建议位置：`shared/lib/onboarding-helpers.ts`）
  - 保留 OnboardingSeed `onComplete/onSkip` 中显式 `setShowGuide(true)` 的路径（真正的新用户场景 3.2）
- [ ] 单元测试：
  - `components/coach-mark.test.tsx`（describe 字符串：`'CoachMark overlay (regression: fix-coach-mark-block-scroll)'`）：
    - `should_advance_step_when_overlay_tapped_without_swipe`
    - `should_NOT_advance_when_touch_moves_more_than_10px`
    - `should_call_onComplete_when_skip_button_clicked`
    - `should_stop_propagation_so_skip_does_not_advance_overlay`
    - `should_render_skip_button_with_data_testid`
  - `shared/lib/onboarding-helpers.test.ts`（describe：`'markGuideDoneIfOldUser (regression: fix-coach-mark-block-scroll)'`）：
    - `should_write_guide_done_when_onboarded_and_missing_guide_done`
    - `should_not_write_when_user_id_is_null`
    - `should_not_overwrite_when_guide_done_already_true`
- [ ] E2E：`e2e/fix-coach-mark-block-scroll.spec.ts` 覆盖行为 1~3（best-effort，Playwright touchscreen emulation）
- [ ] `specs/fix-onboarding-old-account.md`：在结尾补一行说明"CoachMark `guide-done` 路径由 fix-coach-mark-block-scroll 补齐"

## 回归保护

测试用例 describe 块统一使用形如 `'CoachMark overlay (regression: fix-coach-mark-block-scroll)'` 的标注。任何修改 CoachMark overlay 触发逻辑或 onboarding guide-done 判定的 PR 都必须保留此 spec 的测试。
