---
id: "fix-briefing-device-fk"
title: "Fix: 简报缓存 FK 违规 — daily_briefing 残留 device_id 双路径"
status: completed
domain: report
risk: medium
dependencies: ["daily-report-core.md", "fix-device-id-cleanup.md"]
superseded_by: null
backport: daily-report-core.md#场景 1
created: 2026-07-03
updated: 2026-07-03
---

# Fix: 简报缓存 FK 违规 — daily_briefing 残留 device_id 双路径

## 概述

生产环境 daily-loop 每次生成早/晚简报后缓存写入失败（`daily_briefing_device_id_fkey` 外键违规），
导致简报缓存机制完全失效：每次打开简报都重新走 AI 生成（浪费 token + 延迟），
且 proactive 推送的"已生成"判断永远为否。

## Bug 现象

- 生产 pm2 error 日志反复出现：
  `[daily-loop] Failed to cache briefing: insert or update on table "daily_briefing" violates foreign key constraint "daily_briefing_device_id_fkey"`
- 简报功能表面正常（实时生成兜底），但缓存从未命中。

## 根因

fix-remove-device-id / fix-device-id-cleanup（均已 completed）清理 deviceId 概念时**漏掉了简报链路**：

1. `gateway/src/handlers/daily-loop.ts` 三处 `const uid = userId ?? deviceId`，
   登录用户调用 `briefingRepo.upsert(uid, ...)` 时把 **userId 塞进 `device_id` 列**；
   该列外键指向 device 表，userId 不存在其中 → FK 违规。
2. `gateway/src/db/repositories/daily-briefing.ts` 仍保留 device_id 双路径
   （`findByDeviceAndDate` / upsert 游客分支 / findFresh 游客分支）。
3. `gateway/src/proactive/engine.ts` 用 `device.userId` 调 `findByDeviceAndDate`
   —— 拿 userId 查 `device_id` 列，永远查不到，缓存判断失效。
4. 迁移 `044_identity_cleanup.sql` 只对 daily_briefing 做了 `DROP NOT NULL`，
   没有删除 `daily_briefing_device_id_fkey` 外键与 `(device_id, briefing_date, briefing_type)` 唯一约束。

## 修复方案

**产品现状：应用已强制登录（无游客模式），所有简报一律按 user_id 归属。**

1. 新迁移 `076_briefing_drop_device_id.sql`：
   - `DROP CONSTRAINT IF EXISTS daily_briefing_device_id_fkey`
   - `DROP CONSTRAINT IF EXISTS daily_briefing_device_id_briefing_date_briefing_type_key`
   - `DROP COLUMN IF EXISTS device_id`（先确认无 VIEW/INDEX 依赖）
   - 兜底清理 user_id 为 NULL 的历史游客行（无法归属，直接删除）
   - user_id 列加 `NOT NULL` 约束（先删 NULL 行再加）
2. `daily-briefing.ts` repo 收敛为纯 user_id 单路径：
   - 删除 `findByDeviceAndDate`、upsert / findFresh 的游客分支
   - `upsert(userId, date, type, content)` 签名去掉 deviceId 参数
   - `DailyBriefing` 接口删除 `device_id` 字段
3. `daily-loop.ts`：`uid = userId ?? deviceId` 改为直接要求 userId，
   无 userId 时跳过缓存（不再伪装成 deviceId 写入）
4. `proactive/engine.ts`：`findByDeviceAndDate(device.userId, ...)` → `findByUserAndDate(device.userId, ...)`

## 1. 简报缓存

### 场景 1.1: 登录用户简报缓存命中
```
假设 (Given)  登录用户今天已生成过早报
当   (When)   用户再次打开今日简报
那么 (Then)   秒开显示相同内容（缓存命中，不重新 AI 生成）
```

### 场景 1.2: 缓存写入不再报 FK 错误
```
假设 (Given)  登录用户触发早报或晚报生成
当   (When)   系统完成 AI 生成并写入缓存
那么 (Then)   缓存写入成功，服务日志无 FK 违规告警
并且 (And)    同一用户同一天重复生成走 upsert 更新而非报错
```

### 场景 2.1: 异常处理 — 缺失用户身份
```
假设 (Given)  内部调用简报生成时未携带用户身份（理论不可达路径）
当   (When)   系统尝试缓存简报
那么 (Then)   跳过缓存写入并记录告警，简报内容正常返回
并且 (And)    不产生任何伪造归属的缓存记录
```

## 验收行为（E2E 锚点）

> 本 fix 为纯后端数据链路修复，用户可见行为无变化（简报打开更快属于性能改善）。
> 验收以 gateway 单元测试 + 生产日志观察为准，不新增 E2E（e2e 基础设施当前不稳定，
> 且该行为无法从 UI 稳定断言缓存命中与否）。

### 行为 1: 简报重复打开秒开（仅生产观察，不生成 E2E）
1. 用户打开今日简报并等待生成完成
2. 用户关闭后再次打开今日简报
3. 简报应立即显示相同内容，服务端日志无 FK 告警

## 边界条件
- [ ] 同一用户同一天重复生成（upsert 更新路径）
- [ ] userId 缺失时跳过缓存不抛错
- [ ] 迁移对存量 user_id=NULL 的游客行的清理
- [ ] 迁移幂等（重复执行不报错）

## 影响文件
- `supabase/migrations/076_briefing_drop_device_id.sql`（新建）
- `gateway/src/db/repositories/daily-briefing.ts`
- `gateway/src/handlers/daily-loop.ts`
- `gateway/src/proactive/engine.ts`
- `gateway/src/handlers/daily-loop.test.ts`（回归测试，describe 标注 `regression: fix-briefing-device-fk`）
