---
id: fix-processing-stuck
title: "Fix: 录音卡「AI 处理中」— ASR 无超时 + 僵尸记录清扫精细化"
status: completed
backport: recording-resilience.md#场景 1.6
domain: voice
risk: medium
dependencies: ["recording-resilience.md", "fix-oss-image-traffic-storm.md", "fix-recording-display-latency.md"]
superseded_by: null
created: 2026-09-14
updated: 2026-09-14
---

# Fix: 录音卡「AI 处理中」永不恢复

## Bug 现象
用户录音后，时间线上的卡片长时间（直至 30-40 分钟清扫兜底）停留在「AI 处理中...」骨架屏，无任何可操作出口。

## 根因分析
1. **`transcribeAudioFile` 无超时**（gateway/src/handlers/asr.ts）：retry-audio 把 record 置 `processing` 后调用 Python DashScope 文件识别；若 Python 进程挂起（网络停滞/机器休眠/进程僵死），Promise 永不 settle → record 永远卡在 `processing`（无 transcript）。
2. **进程死亡绕过 catch**：retry-audio 的 catch 会把 status 回滚为 pending_retry，但 gateway worker 崩溃/被杀时 catch 不会执行，同样留下 processing 僵尸。
3. **僵尸清扫粒度过粗**：sweep-stale-records 对 processing/uploading 统一 30 分钟阈值且一律置 failed——processing 卡住 30 分钟才翻转为「失败」，且失败卡片没有重试入口（本地音频明明还在）。

## 修复方案

### 方案 1：transcribeAudioFile 加超时
- 默认 120s（env `ASR_TRANSCRIBE_TIMEOUT_MS` 可调）；超时 kill Python 子进程并 reject `ASR transcribe timeout`。
- retry-audio 既有 catch 会把 status 回滚为 `pending_retry` → 前端卡片自动变为「录音未处理 + 重试」（上次修复已让轮询覆盖 pending_retry，5s 内可见）。

#### 场景 1.1: ASR 超时 → record 回滚可重试
```
假设 (Given)  一条录音通过 retry-audio 进入处理（status=processing）
当   (When)   Python ASR 进程超过 120s 未返回结果
那么 (Then)   transcribeAudioFile reject 超时错误并杀死子进程
并且 (And)    retry-audio catch 将 record status 回滚为 pending_retry
并且 (And)    前端轮询发现状态变化，卡片显示「录音未处理」与重试按钮
```

### 方案 2：僵尸清扫精细化
- processing 阈值从 30min 缩至 **10min**（env `STALE_PROCESSING_THRESHOLD_MS`）；uploading 保持 30min 不变。
- 分流转置：无 transcript 的 processing 僵尸 → **pending_retry**（用户本地音频可重试恢复）；有 transcript 的 processing 僵尸 → failed（内容已可见，仅标记失败）；uploading → failed（现状不变）。

#### 场景 2.1: 无 transcript 的 processing 僵尸 → pending_retry
```
假设 (Given)  一条 record 处于 processing 且无 transcript，updated_at 超过 10 分钟未变
当   (When)   僵尸清扫任务执行
那么 (Then)   record status 被置为 pending_retry
并且 (And)    用户时间线上该卡片变为「录音未处理」并提供重试入口
```

#### 场景 2.2: 有 transcript 的 processing 僵尸 → failed
```
假设 (Given)  一条 record 处于 processing 且已有 transcript，updated_at 超过 10 分钟未变
当   (When)   僵尸清扫任务执行
那么 (Then)   record status 被置为 failed
并且 (And)    卡片显示已有内容与失败标记
```

#### 场景 2.3: uploading 僵尸行为不变
```
假设 (Given)  一条 record 处于 uploading 且 updated_at 超过 30 分钟未变
当   (When)   僵尸清扫任务执行
那么 (Then)   record status 被置为 failed（与现状一致）
```

### 方案 3：内部触发端点
- 新增 `POST /api/v1/ops/sweep-stale`，复用 ops 路由的 checkOpsAccess（internal token / 管理员 JWT），立即执行一次清扫并返回 `{ swept: number }`。
- 用途：运维手动触发 + E2E 验证锚点。

#### 场景 3.1: 内部 token 触发清扫
```
假设 (Given)  数据库中存在超龄僵尸 record
当   (When)   收到携带 Bearer INTERNAL_API_TOKEN 的 POST /api/v1/ops/sweep-stale 请求
那么 (Then)   立即执行一次清扫并返回 swept 数量
```

#### 场景 3.2: 无凭证拒绝
```
假设 (Given)  请求未携带任何凭证
当   (When)   请求 POST /api/v1/ops/sweep-stale
那么 (Then)   返回 401
```

## 验收行为（E2E 锚点）

> 前置：pnpm dev（3000）+ gateway（3001）。僵尸老化通过脚本 UPDATE updated_at 模拟。

### 行为 1: 无 transcript 的 processing 僵尸 → 清扫后可重试
1. API 注册登录，POST /records 创建 status=processing 的记录（无 transcript）
2. 脚本将该记录 updated_at 老化到 15 分钟前
3. 携带 internal token POST /api/v1/ops/sweep-stale → swept ≥ 1
4. GET /records/:id → status = pending_retry
5. 打开时间线 → 该卡片显示「录音未处理」与重试按钮（非「AI 处理中」骨架）

### 行为 2: 正常录音路径不受伤（回归）
1. 复用 e2e/recording-display-latency.spec.ts 行为 2/3（WS 秒级建单 + retry-audio 完成推送），必须保持全绿

## 边界条件
- [x] ASR 正常 5-15s 完成 → 超时定时器不触发，行为不变
- [x] 超时 kill 后 python close 事件再触发 reject → Promise 已 settle，二次回调无害
- [x] 清扫中 record 恰好被正常流程翻为 completed → UPDATE WHERE status IN (...) 不匹配，无影响
- [x] processing 僵尸恰好有本地音频已被用户删除 → pending_retry 卡片重试时提示本地无音频（既有 M5 分支）
- [x] 多实例并发清扫 → 单行 UPDATE 幂等（现状）

## 接口约定
- `POST /api/v1/ops/sweep-stale` → `{ swept: number }`；鉴权同 GET /api/v1/ops/overview
- 新增 env：`ASR_TRANSCRIBE_TIMEOUT_MS`（默认 120000）、`STALE_PROCESSING_THRESHOLD_MS`（默认 600000）

## Implementation Phases
- [ ] Phase 1: transcribeAudioFile 超时（kill + reject）
- [ ] Phase 2: sweep-stale-records 分流（processing 10min + 无 transcript → pending_retry）
- [ ] Phase 3: POST /api/v1/ops/sweep-stale 内部端点
- [ ] Phase 4: E2E 行为 1 通过 + 回归全绿

## 涉及文件
- `gateway/src/handlers/asr.ts` — transcribeAudioFile 超时
- `gateway/src/jobs/sweep-stale-records.ts` — 分流清扫
- `gateway/src/routes/ops.ts` — sweep-stale 端点
- `gateway/scripts/` — E2E 辅助脚本（老化 record updated_at）

## 备注
- 已手动将用户卡死的 record（7b47c1bb）置回 pending_retry 恢复可操作状态。
- 本修复不改动前端：pending_retry / failed 卡片 UI 均已存在。
