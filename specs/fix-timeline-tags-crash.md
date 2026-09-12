---
id: "fix-timeline-tags-crash"
title: "Fix: 时间线页 tags 渲染对象导致整页崩溃"
status: completed
domain: ui
risk: medium
dependencies: ["record-hierarchy-tags.md"]
superseded_by: null
backport: record-hierarchy-tags.md#场景 1.1
created: 2026-06-17
updated: 2026-06-17
---

# Fix: 时间线页 tags 渲染对象导致整页崩溃

## 概述
PC 端时间线页 `/timeline` 把日记的标签（tags）当成字符串数组渲染，但后端实际返回的是 `{ id, name }` 对象数组，导致 React 抛出 `Objects are not valid as a React child (found: object with keys {id, name})`，整页白屏崩溃。本 fix 让时间线正确渲染标签名称。

## 复现条件
- 账号下存在至少一条带标签的日记
- 用户进入 PC 端 `/timeline` 页面
- 现象：整页白屏，控制台报 `Objects are not valid as a React child` + `Encountered two children with the same key, [object Object]`

## 根因
- 后端 `GET /api/v1/records` 对每条记录返回 `tags: Array<{ id: string; name: string }>`（gateway/src/routes/records.ts 的 tagMap）
- 前端 `app/timeline/page.tsx` 两处把元素当字符串：
  - 第 336-339 行（时间线卡片底部标签）：`r.tags.map((t: string) => <span key={t}>{t}</span>)`
  - 第 489-492 行（右侧详情面板标签）：`selectedRecord.tags.map((t: string) => <span key={t}>{t}</span>)`
- `key={t}` 渲染成 `[object Object]`（重复 key），`{t}` 直接渲染对象 → React 致命错误
- 前端类型定义不统一：`NoteItem.tags` 标成 `string[]`（错），`NoteDetail.tags` 标成 `Tag[]`（对）

## 1. 时间线标签渲染

### 场景 1.1: 进入时间线查看带标签的日记
```
假设 (Given)  账号下有一条带「工作」「读书」两个标签的日记
当   (When)   用户打开 /timeline 页面
那么 (Then)   页面正常渲染，不白屏
并且 (And)    该日记卡片底部显示「工作」「读书」两个标签文字
```

### 场景 1.2: 查看日记详情面板的标签
```
假设 (Given)  时间线已正常显示日记列表
当   (When)   用户点击某条带标签的日记
那么 (Then)   右侧详情面板展开，显示该日记的标签名称
并且 (And)    每个标签是可辨认的中文文字而非「[object Object]」
```

## 2. 异常与边界

### 场景 2.1: 日记没有标签
```
假设 (Given)  账号下有一条没有任何标签的日记
当   (When)   用户打开 /timeline 页面
那么 (Then)   该日记卡片正常显示，标签区域为空
并且 (And)    不出现空标签块或报错
```

### 场景 2.2: 标签名称重复
```
假设 (Given)  某日记的标签列表里存在两个同名但不同来源的标签
当   (When)   用户打开 /timeline 页面
那么 (Then)   两个标签都能稳定显示
并且 (And)    控制台不出现重复 key 警告
```

## 验收行为（E2E 锚点）

> 纯用户视角，用于生成独立 E2E 测试。

### 行为 1: 时间线不再因标签崩溃
1. 用户登录后打开 `/timeline` 页面
2. 页面应正常显示日记时间线（标题、日期、内容）
3. 带标签的日记卡片底部应显示标签文字
4. 页面不应出现白屏或「Application error」

### 行为 2: 详情面板标签可读
1. 用户在时间线点击一条带标签的日记
2. 右侧详情面板应展开
3. 标签区域应显示中文标签名，而非 `[object Object]`

## 边界条件
- [ ] 日记无标签（空数组）
- [ ] 日记有大量标签（超过卡片宽度，换行显示）
- [ ] 标签名称为空字符串
- [ ] 同名标签去重 key 稳定
- [ ] ⚠️ 不破坏 `features/notes/note-card.tsx`、`notes-timeline.tsx` 现有的 `string[]` 本地合成结构（这两处数据来源不同，运行时行为不得改变）

## 修复方案（实现参考，非场景）

将 `app/timeline/page.tsx` 两处渲染改为读取对象字段：

```tsx
{r.tags.map((t) => (
  <span key={t.id} className="px-1.5 py-0.5 bg-sand rounded text-[#6B5E52]">
    {t.name}
  </span>
))}
```

并统一类型：把时间线使用的 record 列表类型中 `tags` 标注为 `Array<{ id: string; name: string }>`（与后端契约和 `NoteDetail.tags: Tag[]` 对齐）。修正 `shared/lib/types.ts` 中 `NoteItem.tags: string[]` 的错误标注，避免其他消费点再次踩坑。

⚠️ 注意：`features/notes/components/note-card.tsx`、`notes-timeline.tsx` 当前消费的 `note.tags` 是 `string[]`（数据来源不同，为合成的本地结构），本 fix **不改动**这两处的运行时行为，仅修正 PC timeline；类型统一时需确认不破坏这两处。

## 回归测试要求
- describe 块标注 `regression: fix-timeline-tags-crash`
- 测试用例：传入 `tags: [{id, name}]` 的 record 渲染时间线卡片，断言渲染出 `name` 文本且不抛错

## 依赖
- record-hierarchy-tags.md（tags 数据结构定义）
- 后端 `GET /api/v1/records` 返回契约

## Implementation Phases (实施阶段)
- [ ] Phase 1: 修正 timeline 两处渲染 + 类型标注
- [ ] Phase 2: 回归测试 + 全量 E2E

## 备注
- 后端契约（tags 为对象数组）保持不变，本 fix 让前端对齐契约
- 长期建议：统一所有 record 列表/详情的 tags 类型为对象数组，消除 `string[]` 与 `Tag[]` 的分裂
