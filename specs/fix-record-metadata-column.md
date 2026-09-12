---
id: "fix-record-metadata-column"
title: "Fix: record.metadata 列缺失导致轻量分类与预抽取失败"
status: completed
domain: cognitive
risk: medium
dependencies: ["cognitive-engine-v2.md"]
superseded_by: null
backport: cognitive-engine-v2.md#场景 1.1
created: 2026-06-17
updated: 2026-06-17
---

# Fix: record.metadata 列缺失导致轻量分类与预抽取失败

## 概述
后端 digest 管线在处理日记时，需要把 @路由结果、预抽取结果、AI 轻量分类结果写入 `record.metadata`（JSONB），但数据库 record 表从未创建过 metadata 列，导致每次写入都报 `column "metadata" does not exist`（PostgreSQL 42703），日记的自动归类静默失败。本 fix 补上该列并加固容错。

## 复现条件
- 用户提交一条没有 @路由前缀的日记
- 后端 digest 管线触发轻量分类
- 后端日志出现：`[digest] 轻量分类失败 for record <id>: error: column "metadata" does not exist`

## 根因
- `gateway/src/db/repositories/record.ts:21` 的 Record 接口声明了 `metadata`，且 `mergeMetadata`（record.ts:427-436）执行 `UPDATE record SET metadata = COALESCE(metadata, '{}'::jsonb) || $1::jsonb ...`
- 但 supabase/migrations 中**没有任何** migration 给 record 表添加 metadata 列（migration 061 的注释「record.metadata 已有」是错误的）
- 三处写入点全部失败：
  - `gateway/src/handlers/digest.ts:137` — 写 `target_path`（@路由解析结果）
  - `gateway/src/handlers/digest.ts:153` — 写 `pre_extract`（预抽取结构化信息）
  - `gateway/src/cognitive/lightweight-classifier.ts:148` — 写 `classified_path`（AI 分类路径）
- 当前最新 migration 为 075，新增编号应为 076

## 1. 日记自动归类

### 场景 1.1: 提交无 @路由的日记触发轻量分类
```
假设 (Given)  用户已登录，账号正常
当   (When)   用户提交一条普通日记（不带 @页面前缀），如「今天研究了 React 的并发渲染」
那么 (Then)   后端处理完成，日记被自动归类到合适的知识页
并且 (And)    后端日志不出现「column metadata does not exist」错误
```

### 场景 1.2: 预抽取结构化信息落库
```
假设 (Given)  用户提交一条含日期和金额的日记，如「下周三还信用卡 3000 元」
当   (When)   后端 digest 管线处理该日记
那么 (Then)   预抽取的日期与金额信息被成功保存
并且 (And)    处理过程不报错
```

## 2. 异常与容错

### 场景 2.1: 分类写入失败不阻断主流程
```
假设 (Given)  metadata 写入因任何原因失败
当   (When)   digest 管线执行到轻量分类步骤
那么 (Then)   主流程继续完成，日记仍正常入库并显示在时间线
并且 (And)    失败仅记录为警告日志，不抛出异常中断处理
```

## 验收行为（E2E 锚点）

> 纯用户视角，用于生成独立 E2E 测试（后端管线行为，通过观测结果验证）。

### 行为 1: 普通日记提交后被自动归类
1. 用户在写作页提交一条普通日记
2. 等待后端处理完成
3. 该日记应出现在时间线
4. 一段时间后该日记应被关联到某个知识页（自动归类生效）

## 边界条件
- [ ] metadata 列对历史 record 默认值（应为 `{}`）
- [ ] 同一 record 多次 mergeMetadata（JSONB 合并不丢已有 key）
- [ ] metadata 写入失败时主流程不中断
- [ ] `SELECT *` 返回 record 时包含 metadata 字段不破坏前端

## 修复方案（实现参考，非场景）

### Migration 076
新建 `supabase/migrations/076_record_metadata.sql`：
```sql
ALTER TABLE record ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
```
- 类型与默认值对齐 wiki_page.metadata（054_wiki_page.sql）
- 历史数据自动获得 `{}`，无需 backfill，无需索引

### 容错确认（现状已充分，无需改动稳定代码）
经核验，三处写入的容错**已存在**：digest.ts:137 @路由在 try/catch 内（:140-143）、digest.ts:153 预抽取是 `.catch(() => {})`、lightweight-classifier 是 fire-and-forget。因此本 fix 核心是补 migration 076；实现时仅需**确认**现有容错充分，**不要**改动这些已稳定的 catch 逻辑（避免画蛇添足）。

## 回归测试要求
- describe 块标注 `regression: fix-record-metadata-column`
- 测试：mergeMetadata 写入后再读取，断言 metadata 含写入的 key；migration 应用后 record 表存在 metadata 列

## 依赖
- cognitive-engine-v2.md（digest / 轻量分类管线）
- migration 076

## Implementation Phases (实施阶段)
- [ ] Phase 1: 新建 migration 076 并应用到数据库
- [ ] Phase 2: 确认 digest 现有容错充分（不改动稳定的 catch 逻辑）
- [ ] Phase 3: 回归测试 + 全量验证

## 备注
- 修正 migration 061 中「record.metadata 已有」的错误注释（在 076 的注释中说明）
- 加列后，digest 中原本被 catch 静默吞掉的 metadata 错误会消失，归类功能恢复
