---
id: fix-recording-display-latency
title: "Fix: 录音完成到上屏延迟约 2 分钟 — 复用实时 ASR + 完成推送 + 轮询覆盖"
status: completed
backport: recording-resilience.md#场景 1.6
domain: voice
risk: high
dependencies: ["voice-routing.md", "recording-resilience.md", "fix-cold-resume-silent-loss.md"]
superseded_by: null
created: 2026-09-14
updated: 2026-09-14
---

# Fix: 录音完成到上屏延迟约 2 分钟

## Bug 现象
用户松手结束录音后，toast 立即提示「已记录」，但时间线上真正的日记卡片要等约 2 分钟才出现，体验极差。

## 根因分析（链路探查结论）

1. **松手即丢弃实时识别结果**：`fab.tsx` 普通录音松手时发送 `asr.cancel`，杀掉 gateway 上已运行整个录音过程的实时 ASR 会话；随后本地 capture 经 HTTP 推送（POST /records + retry-audio），服务端对整段 WAV **冷启动 Python + DashScope 文件识别重新转写一遍**（10-60s，随音频时长线性增长）。实时识别完全白费。
2. **HTTP 路径完成无推送**：retry-audio 触发的 `processEntry` 完成后不发任何 WS 消息（对比 WS 实时路径有 `process.result` 推送），前端只能依赖 5s 轮询发现完成。
3. **轮询启动竞态**：`useNotes` 轮询仅当列表中已存在 uploading/uploaded/processing 记录才启动，且触发集合不含 `pending_retry`；`recording:uploaded` 触发的首次 fetch 几乎必然先于服务端建单返回 → 轮询不启动 → 直到切页/下拉才刷新，感知延迟被放大到分钟级。
4. 全链路严格串行：200ms debounce → 鉴权 RTT → 建单 RTT → WAV 上传 → ASR → OSS → LLM，每环叠加。

## 修复方案（三部分）

### 方案 1（主修复）：在线普通录音复用实时 ASR 结果

松手时若 WS 已连接，发 `asr.stop`（而非 `asr.cancel`），gateway 用录音期间已完成的实时转写**直接创建 record**，省掉整个重转写阶段。

- **clientId 全链路幂等**：录音开始时生成的 uuid（现 `cacheIdRef`）同时作为 ①asr.start 的 `clientId` ②本地 capture 的 `localId` ③HTTP 推送的 `client_id`。gateway session 记录 clientId，`createRecordAndProcess` 以 `client_id` 建单，与 HTTP 推送共享 `(user_id, client_id)` 唯一约束幂等。
- **23505 竞态回退**：WS 建单撞唯一约束时（HTTP 推送已先建单），按 client_id 找到已有 record：若仍为 `pending_retry` 则接管（写 transcript + processEntry）；否则只回 `asr.done` 携带已有 recordId。
- **前端 asr.done**：被接受且带 recordId 时，标记本地 capture synced（已有 C1 逻辑）+ 额外 `emit("recording:uploaded")` 立即刷新时间线（record 已存在，轮询随即启动）。
- **离线/WS 未连**：不发 `asr.stop`，维持现有本地优先 HTTP 推送路径（兜底完全不变）。
- ⚠️ gateway **不回显 sessionId**：前端 M3 过滤器对「payload 无 sessionId 且当前无录音」的 asr.done 才接受，回显反而会被误杀。

#### 场景 1.1: 在线普通录音松手 → 发 asr.stop
```
假设 (Given)  用户正在普通录音（非指令模式），且本次录音期间 WS 流式识别已建立
当   (When)   用户松手结束录音
那么 (Then)   前端向 gateway 发送 asr.stop（不再发送 asr.cancel）
并且 (And)    本地 capture 照常落地（localId 等于 asr.start 携带的 clientId）
并且 (And)    gateway 用实时转写结果直接创建 record（带 client_id），不再整段重转写
并且 (And)    前端收到 asr.done 后时间线立即刷新，数秒内可见新日记
```

#### 场景 1.2: 离线录音松手 → 维持本地优先推送
```
假设 (Given)  用户录音期间 WS 未连接
当   (When)   用户松手结束录音
那么 (Then)   前端不发送 asr.stop / asr.cancel
并且 (And)    本地 capture 落地后由 HTTP 推送路径上屏（现状不变）
```

#### 场景 1.3: WS 建单与 HTTP 推送竞态 → 幂等不重复
```
假设 (Given)  在线录音松手后 asr.stop 与本地 capture 的 HTTP 推送几乎同时到达 gateway
当   (When)   两条路径以相同 client_id 创建 record
那么 (Then)   唯一约束保证只存在一条 record
并且 (And)    后到的一方幂等复用已有 record（HTTP 侧 23505 回放 / WS 侧 findByClientId 接管或仅回 asr.done）
并且 (And)    retry-audio 对非 pending_retry 的 record 返回 409，前端视为成功
```

#### 场景 1.4: asr.done 丢失 → HTTP 兜底不重复
```
假设 (Given)  gateway 已通过 asr.stop 创建 record（带 client_id）
当   (When)   asr.done 因 WS 断连未到达前端
那么 (Then)   本地 capture 保持 pending，稍后由 HTTP 推送
并且 (And)    POST /records 命中 client_id 幂等回放，不产生重复日记
```

#### 场景 1.5: 指令录音行为不变
```
假设 (Given)  用户上滑进入指令模式录音
当   (When)   用户松手
那么 (Then)   仍发送 asr.stop { forceCommand: true }（现状不变）
```

### 方案 2：retry-audio 完成后 WS 推送 process.result

HTTP 推送路径的 `processEntry` 完成后，通过 `getProactiveEngine().sendToUser` 向用户推送 `process.result`（消息格式与 WS 实时路径一致），前端收到后立即刷新时间线，不再依赖轮询发现完成。

#### 场景 2.1: HTTP 路径处理完成 → 即时推送
```
假设 (Given)  一条录音通过 retry-audio 完成 ASR 并触发 processEntry
当   (When)   processEntry 成功完成
那么 (Then)   gateway 向该用户的活跃 WS 连接推送 process.result
并且 (And)    前端收到后 emit("recording:processed") 刷新时间线
```

#### 场景 2.2: 用户离线 → 静默兜底
```
假设 (Given)  processEntry 完成时用户无活跃 WS 连接
当   (When)   sendToUser 找不到连接
那么 (Then)   推送静默丢弃，前端轮询/visibilitychange 兜底（现状不变）
```

### 方案 3：前端轮询覆盖 pending_retry + 推送完成事件刷新

- `useNotes` 轮询触发集合补充 `pending_retry`。
- sync-orchestrator 推送成功标记 capture synced 后，dispatch `capture:synced` 事件；`useNotes` 监听并立即 `fetchNotes(true)`——HTTP 路径下 record（processing）随即可见，轮询启动，进度渐进更新。

#### 场景 3.1: 列表含 pending_retry 记录 → 轮询启动
```
假设 (Given)  时间线列表中存在 status 为 pending_retry 的记录
当   (When)   useNotes 评估是否需要轮询
那么 (Then)   轮询启动（与 uploading/uploaded/processing 同等对待）
```

#### 场景 3.2: capture 推送成功 → 时间线立即刷新
```
假设 (Given)  本地 capture 经 HTTP 推送成功并标记 synced
当   (When)   sync-orchestrator 完成标记
那么 (Then)   dispatch capture:synced 事件
并且 (And)    useNotes 收到后立即刷新时间线
```

#### 场景 3.3: 无未完成记录 → 轮询停止
```
假设 (Given)  时间线列表中没有任何 pending_retry/uploading/uploaded/processing 记录
当   (When)   useNotes 评估是否需要轮询
那么 (Then)   轮询停止（现状不变）
```

## 验收行为（E2E 锚点）

> 环境：pnpm dev（3000）+ gateway pnpm dev（3001，含 DASHSCOPE_API_KEY）+ Python/dashscope SDK。
> 语音由 Windows SAPI（Microsoft Huihui zh-CN）合成为 WAV/PCM。

### 行为 1: pending_retry 记录触发时间线轮询
1. API 注册登录，POST /records 创建 status=pending_retry 的记录
2. 打开时间线，记录卡片可见（标题「处理中...」）
3. 12 秒内观测到 ≥2 次 GET /api/v1/records 轮询请求

### 行为 2: WS 实时路径秒级建单 + client_id 幂等
1. API 注册登录；测试侧建立 WS 连接并 auth
2. 发送 asr.start（带 clientId）→ 流式发送合成语音 PCM → asr.stop
3. 20 秒内收到 asr.done 且 recordId 非空
4. 以相同 client_id POST /records → 幂等返回同一 record id（不重复建单）
5. GET /records/:id → transcript 非空，status 为 processing 或 completed

### 行为 3: HTTP retry-audio 兜底路径完整完成（回归）
1. API 注册登录，POST /records（client_id + status=pending_retry）
2. POST /records/:id/retry-audio 上传合成语音 WAV
3. 90 秒内轮询 GET /records/:id → status 变为 completed
4. 再次 POST /records 同 client_id → 幂等返回同一 id

## 边界条件
- [x] asr.stop 后 python 无响应（无 asr.done）→ 本地 capture 仍 pending，HTTP 推送兜底，client_id 幂等
- [x] 松手后 1-3s 内开始新录音 → startASR 替换旧 session（旧 finish 被 taskId 校验拦截），旧录音走 HTTP 兜底
- [x] asrMode=upload 设置 → 维持 upload 模式现状（stop 后整转），不受本修复影响
- [x] 30s push 超时重试 → retry-audio 409 幂等成功（现状）
- [x] guest（未登录）录音 → 无 WS 认证会话，不进入 asr.stop 路径，行为不变
- [x] WS 已连接但本次录音未建立 streaming（session 不存在）→ asr.stop 为 no-op，HTTP 兜底
- [x] process.result 到达时 fab 未挂载/页面已离开 → 事件无人消费，无副作用

## 接口约定

### WS asr.start payload（新增可选字段）
```json
{ "mode": "realtime", "notebook": "...", "sourceContext": "timeline", "sessionId": "...", "clientId": "<uuid>" }
```
- `clientId` 可选；缺省时行为与现状完全一致（record 不带 client_id）

### WS asr.done payload（不变）
```json
{ "transcript": "...", "recordId": "<server id>", "duration": 12 }
```

### WS process.result（HTTP 路径新增推送，格式同 WS 路径）
```json
{ "type": "process.result", "payload": { "recordId": "...", ... } }
```

### 前端事件（新增）
- `capture:synced`（window CustomEvent，detail: { localId, serverId }）— sync-orchestrator 推送成功后派发

## Implementation Phases
- [ ] Phase 1: 前端 — decideFinishDispatch 普通+在线改发 asr.stop；asr.start 携带 clientId；saveFabCapture/captureStore.create 支持显式 localId；asr.done 接受时 emit("recording:uploaded")
- [ ] Phase 2: gateway — asr.start 接收 clientId 存入 session；createRecordAndProcess 带 client_id 建单 + 23505 回退接管；retry-audio processEntry 完成后 sendToUser process.result
- [ ] Phase 3: 前端 — useNotes 轮询集合加 pending_retry；sync-orchestrator dispatch capture:synced；useNotes 监听该事件刷新
- [ ] Phase 4: E2E 三个行为全部通过 + 全量回归无新增失败

## 涉及文件
- `features/recording/lib/fab-capture.ts` — decideFinishDispatch 决策变更
- `features/recording/components/fab.tsx` — asr.start 带 clientId / 松手分发 / asr.done 刷新
- `shared/lib/capture-store.ts` — create 支持显式 localId
- `gateway/src/handlers/asr.ts` — session.clientId / createRecordAndProcess 幂等
- `gateway/src/index.ts` — asr.start 消息类型透传 clientId
- `gateway/src/routes/records.ts` — retry-audio 完成推送 process.result
- `features/notes/hooks/use-notes.ts` — 轮询触发集合 + capture:synced 监听
- `shared/lib/sync-orchestrator.ts` — dispatch capture:synced

## 备注
- 本修复将「实时 ASR 复用」与「本地优先捕获」两条链路通过 client_id 幂等统一：在线走 WS 快车道（秒级），离线走 HTTP 兜底（现状），竞态由唯一约束 + 回退逻辑保证不重复。
- 设计文档 `docs/gene/ai-processing.md` 预期「ASR 2-10s」正是基于实时复用，本修复使实现与文档重新对齐。
- 录音防丢语义不变：本地 capture 仍然每次都落地，HTTP 推送仍然待命。
