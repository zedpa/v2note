---
id: "fix-tech-debt-cleanup"
title: "Fix: 技术债清理 — __inbox__ 入口 / structure-panel 孤儿组件 / gateway mock 基建"
status: completed
domain: infra
risk: medium
dependencies: ["topic-lifecycle.md"]
superseded_by: null
backport: topic-lifecycle.md#边界条件
created: 2026-09-13
updated: 2026-09-13
---

# Fix: 技术债清理（三项）

## 概述

fix-cluster-frontend-removal 的 Phase 3 审查与 gateway 测试基线留下三项技术债，本次一并清理：

1. **__inbox__ 未归类入口 UI 不可达**：后端 `GET /api/v1/records?wiki_page_id=__inbox__` 已支持未归类过滤（records.ts:67），`app/timeline/page.tsx` 注释声称支持，但 PC 时间线侧栏只有「全部 + topics」，无可点击入口，后端能力在 UI 上不可达。（移动端 sidebar-drawer 与 app/page.tsx 已有「未整理」入口，命名对齐为「未整理」。）
2. **structure-panel.tsx 孤儿组件**：fix-cluster-frontend-removal 中改为 30 行占位后，全仓（含 e2e/测试）已无任何调用方，留有未使用的 `currentText` prop。
3. **gateway 测试 37 个预存量失败**，按根因分四类 —
   - **根因 A（24 个）**：`wiki-compiler.ts:830` `await client.query("ROLLBACK").catch(() => {})`，测试 mock 的 client.query 返回值无 `.catch` → `TypeError: client.query(...).catch is not a function`（wiki-compiler.test 18 + wiki-compiler-phase14.test 6）
   - **根因 B（4 个）**：`digest.test.ts` 的 recordRepo mock 缺 `mergeMetadata` 方法 → `recordRepo.mergeMetadata is not a function` 及连锁断言失败（digest.test）
   - **根因 C（4 个，测试过期）**：`daily-loop.ts` 的晚报在 commit `ec6d8e5`（精简提示词模板重构）中有意改为手写 systemContent + 只加载 Soul，不再调用 `buildSystemPrompt`；测试仍断言 v2 prompt 架构契约 → 4 个断言失败。**实现是对的，测试需对齐**
   - **根因 D（3 个，测试过期）**：`knowledge-lifecycle.ts` 基于 strike 表，strike 已在 migration 064 DROP，实现有意保留签名改 no-op（文件头注释明记）；测试仍断言旧 strike 行为。**实现是对的，测试需对齐 no-op**

## 1. PC 时间线 __inbox__ 入口

### 场景 1.1: 从未整理入口查看未归类日记
```
假设 (Given)  账号下存在未关联任何 wiki page 的已完成 record
当   (When)   用户打开 PC /timeline，点击左侧导航的「未整理」
那么 (Then)   日记流只显示未归类的 record（请求参数 wiki_page_id=__inbox__）
并且 (And)    「未整理」按钮呈选中高亮态
```

### 场景 1.2: 切回全部
```
假设 (Given)  用户正处于「未整理」视图
当   (When)   用户点击「全部」
那么 (Then)   日记流恢复显示全部 record（不带 wiki_page_id 参数）
```

### 边界条件
- [ ] 「未整理」入口位置在「全部」与 topics 列表之间，样式与现有导航按钮一致
- [ ] 未归类 record 为 0 时入口仍显示（与移动端 sidebar-drawer 的 inboxCount>0 才显示不同，PC 侧栏常驻，避免布局跳动），点击后显示空态
- [ ] 选中「未整理」时本地未同步草稿的展示规则与选中具体知识页一致（不显示，因草稿尚未归类无法判定归属）
- [ ] 已归档（archived=true）的 record 不出现在未整理视图（与后端 __inbox__ 分支的 archived 过滤一致）

## 2. structure-panel 孤儿组件删除

### 场景 2.1: 删除后构建与测试不受影响
```
假设 (Given)  features/writing/components/structure-panel.tsx 在全仓（app/ features/ shared/ components/ e2e/）无任何 import（含动态 import 与 barrel re-export，均已核实不存在）
当   (When)   删除该文件
那么 (Then)   根目录 pnpm test（前端，vitest include 不含 gateway）全量通过
并且 (And)    tsc --noEmit 无新增错误，gateway 测试无新增失败
```

## 3. gateway 测试基建修复

### 场景 3.1: fire-and-forget .catch 链对 mock 宽容（根因 A）
```
假设 (Given)  wiki 编译的 ROLLBACK（830 行）与编译日志写入（825 行，24 个失败的首抛点）使用 .query().catch 链
当   (When)   执行事务回滚或编译日志写入且其自身失败
那么 (Then)   两处容错均改 try/catch：失败被吞掉（不掩盖原始异常），对返回非 Promise 的 mock 宽容
并且 (And)    BEGIN/COMMIT/ROLLBACK/release 时序不变
```

### 场景 3.2: digest 测试 mock 与真实 repo 接口对齐（根因 B）
```
假设 (Given)  digest 管线会调用 recordRepo.mergeMetadata 写入轻量分类结果
当   (When)   digest.test.ts 运行
那么 (Then)   recordRepo mock 包含 mergeMetadata 方法
并且 (And)    不再出现 mergeMetadata is not a function
```

### 场景 3.3: daily-loop 晚报测试对齐手写 prompt 实现（根因 C）
```
假设 (Given)  generateEveningSummary 自 commit ec6d8e5 起有意改为手写 systemContent + 只加载 Soul，不调用 buildSystemPrompt
当   (When)   daily-loop.test.ts 运行
那么 (Then)   断言改为行为级（输出契约：headline/accomplishments/stats 结构、空内容时返回空报告、手写 prompt 包含 soul 段）
并且 (And)    删除「断言 buildSystemPrompt 被调用」这类实现耦合断言（用户原则：mock 内部协作的测试易僵化，应改行为断言或删除）
并且 (And)    fix-briefing-prompt-v2 的晚报部分在回写时标注已被 ec6d8e5 重构取代
```

### 场景 3.4: knowledge-lifecycle 过期测试清除（根因 D）
```
假设 (Given)  strike 表已在 migration 064 DROP，knowledge-lifecycle 各函数有意保留签名改为 no-op
当   (When)   knowledge-lifecycle.test.ts 运行
那么 (Then)   断言旧 strike 行为的 describe 块直接删除（测已废弃行为无价值，保留即僵化）
并且 (And)    仅保留最小 no-op 契约守护（返回空、无写操作），防止有人误恢复旧行为
并且 (And)    测试文件头注释说明「旧 strike 行为测试已随表废弃移除，保留 no-op 契约守护」
```

### 场景 3.5: 基线失败清零
```
假设 (Given)  五个基线失败文件：wiki-compiler(18) / wiki-compiler-phase14(6) / daily-loop(5→实际4+1连锁) / digest(4) / knowledge-lifecycle(4→实际3+1连锁)
当   (When)   运行 gateway 全量测试（四类根因修复后）
那么 (Then)   37 个预存量失败全部消除，gateway 测试 0 失败
```

### 边界条件
- [x] 根因 A 改 ROLLBACK（830）+ 编译日志写入（825，首抛点）两处 .catch 链为 try/catch，事务语义不变（BEGIN/COMMIT/ROLLBACK/release 时序不动）
- [ ] 根因 C/D 属于「实现有意变更、测试未跟上」（提交记录与文件头注释可证），修改测试对齐实现是正当的；若排查中发现实现并非有意变更，立即停止并上报主 Agent
- [ ] 修复后基线记忆（gateway-test-baseline）需更新为「0 失败」

## 验收行为（E2E 锚点）

> 模块 1 为用户可见 UI 行为，补 E2E 锚点；模块 2（纯删除）与模块 3（测试基建）无用户可见行为，豁免 E2E——豁免理由：模块 2 的验收由「全量测试 + tsc 不新增错误」承担，模块 3 的验收即测试转绿本身。

### 行为 1: PC 时间线未整理入口
```
假设 (Given)  测试账号下存在至少一条未关联 wiki page 的已完成 record
当   (When)   用户打开 /timeline 并点击左侧导航「未整理」
那么 (Then)   日记流显示该未归类 record，且「未整理」按钮呈选中态
当   (When)   用户点击「全部」
那么 (Then)   日记流恢复显示全部 record
```

## 接口约定

- `GET /api/v1/records?wiki_page_id=__inbox__`：既有契约，本 fix 不改动
- 前端：`listRecords({ wiki_page_id: "__inbox__" })`（既有参数通道）

## 回归测试要求

- 场景 1.1/1.2：app/timeline 现有测试文件补充用例，describe 标注 `regression: fix-tech-debt-cleanup`
- 场景 2.1：纯删除无法新增测试，**豁免**——回归防护由根目录全量测试 + tsc 承担（若误删有引用的文件，两者必失败）
- 场景 3.1/3.2/3.3/3.4：**豁免新增测试**——既有失败用例转绿即回归防护（修复失败的测试本身就是回归测试）
