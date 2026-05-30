---
id: fix-gateway-url-mismatch
title: "Fix: 网关 WS/HTTP 端点错配导致录音静默丢失"
status: active
domain: infra
risk: high
dependencies: []
backport: recording-resilience.md#1.4
created: 2026-05-30
updated: 2026-05-30
---

# Fix: 网关 WS/HTTP 端点错配导致录音静默丢失

> risk: high 的保留理由：变更 SyncStatusBanner 全局显示策略，且通道失败 fallback 链路直接决定数据是否会再次丢失。属于跨组件影响 + 数据安全攸关，按 high 走每 Phase 用户确认。

## 概述

v0.3.1 客户端默认指向 `ws://47.99.68.126:3001`。WS upgrade 工作正常（用户能看到 ASR 文字识别），但同地址的 HTTP API 完全无响应（生产 HTTP 走 nginx 反代 `v2note.online`）。结果：录音落地本地缓存 → 推送 record 失败 → 用户看不到日记，重启 App 后该日记仍无法恢复。

修复目标：
1. 立即：env 改为 `ws://v2note.online`（已完成）+ 重新发布 APK
2. 加固：WS / HTTP URL 解耦配置；启动期 HTTP 可达性探针 + 用户可见告警 + 与 sync-orchestrator 联动的自动恢复，避免下次错配静默吞数据

## ⚠️ 写场景前必读：用户视角 vs 实现视角

场景 Given/When/Then 必须从用户视角写。When 以用户可执行动作起手；Then 描述用户可见结果，不出现 API/字段/状态机术语。

## 1. 端点可达性告警

### 场景 1.1: 端点正常时无告警

```
假设 (Given)  App 已配置为指向正常运行的服务器（探针 HTTP 响应 2xx/3xx/4xx-鉴权类）
当   (When)   用户打开 App 并停留在主页 3 秒
那么 (Then)   主页顶部不显示任何同步告警条幅
并且 (And)    用户进行录音并松手，时间线在几秒内出现新日记卡片
```

### 场景 1.2: 端点错配时立即告警

```
假设 (Given)  App 的 HTTP 同步通道指向了一个不可达地址（探针超时 / 连接失败 / 5xx / 404）
当   (When)   用户打开 App
那么 (Then)   主页顶部 3 秒内出现红色「同步通道异常」条幅
并且 (And)    条幅副文案为「服务器地址或网络异常，点击重试或前往设置检查」
并且 (And)    条幅上有「重试」按钮
```

### 场景 1.3: 告警状态下录音不丢失（与 fix-cold-resume-silent-loss 对齐）

```
假设 (Given)  主页顶部正在显示「同步通道异常」告警
当   (When)   用户按下录音按钮说一段话并松手
那么 (Then)   时间线在 1 秒内出现一条带「同步中」小圆点指示的卡片（regression: fix-cold-resume-silent-loss 场景 3.2）
并且 (And)    用户重启 App 后该卡片仍然存在（持久化于本地 captureStore）
并且 (And)    同步通道恢复后，该卡片自动转为正常日记（sync-orchestrator 后台重试）
```

### 场景 1.4: 用户点击重试

```
假设 (Given)  主页正在显示「同步通道异常」告警
当   (When)   用户点击告警条幅上的「重试」按钮
那么 (Then)   按钮立即变为「检查中」loading 态（最多持续 3 秒）
并且 (And)    如果通道已恢复，告警条幅消失
并且 (And)    如果通道仍异常，告警条幅恢复显示
```

### 场景 1.5: 通道自动恢复时 banner 消失（与 sync-orchestrator 联动）

```
假设 (Given)  主页正在显示「同步通道异常」告警，用户没有点击重试
当   (When)   用户进行任何捕获操作（录音 / 文字发送），后台 sync-orchestrator 推送成功了任意一条记录
那么 (Then)   告警条幅在该次推送成功后 1 秒内自动消失
并且 (And)    无需用户做任何额外操作
```

## 2. WS / HTTP 端点独立配置

> 场景 2.x 的"配置"动作由打包者（构建期 env）或开发者（运行期 localStorage 手动设置 + 重启）完成。本 fix 不交付调试 UI 入口；普通用户无须接触这些场景。

### 场景 2.1: 默认仍可单 URL 配置

```
假设 (Given)  打包者只配置了 NEXT_PUBLIC_GATEWAY_URL=ws://v2note.online
当   (When)   用户打开 App
那么 (Then)   WebSocket 和 HTTP 请求都走 v2note.online
并且 (And)    用户录音、发送消息、加载日记都能正常工作
```

### 场景 2.2: 高级场景下 WS 与 HTTP 解耦

```
假设 (Given)  打包者同时配置 NEXT_PUBLIC_GATEWAY_URL=ws://47.99.68.126:3001 和 NEXT_PUBLIC_GATEWAY_HTTP_URL=http://v2note.online
当   (When)   用户打开 App 并进行录音
那么 (Then)   实时识别走 WS 配置的地址
并且 (And)    日记保存的网络请求走 HTTP 配置的地址
```

### 场景 2.3: 开发者运行期手动覆盖

```
假设 (Given)  发布的 APK 默认指向 ws://v2note.online，但服务器临时迁移到新地址
当   (When)   打开浏览器/webview 控制台，输入 `localStorage.setItem('voicenote:gatewayUrl', 'ws://new.example.com')` 并重启 App
那么 (Then)   下一次同步立即走新地址
并且 (And)    端点可达性告警基于新地址重新检查
```

### 场景 2.4: WS 通道工作 + HTTP 通道异常时仍告警（regression: 本次 bug 现场）

```
假设 (Given)  WS URL 指向正常服务器（ASR 工作），HTTP URL 指向不可达地址（如 ws://v2note.online + http://47.99.68.126:3001）
当   (When)   用户打开 App 并尝试录音
那么 (Then)   ASR 文字识别正常显示
并且 (And)    主页顶部仍然出现「同步通道异常」告警条幅
并且 (And)    录音落地为「同步中」卡片，不消失
```

## 3. 异常处理

### 场景 3.1: 探针自身超时不阻塞主界面

```
假设 (Given)  网络非常慢，探针请求一直没有响应
当   (When)   用户打开 App
那么 (Then)   主页内容（时间线、待办、侧边栏）正常加载，不卡 loading
并且 (And)    最多等待 3 秒后，顶部出现「同步通道异常」告警条幅
```

### 场景 3.2: 探针失败时录音链路不阻塞

```
假设 (Given)  探针失败，告警条幅显示中
当   (When)   用户立即按下录音按钮
那么 (Then)   录音按钮正常响应，录音过程中能看到波形 / 时长
并且 (And)    松手后时间线出现「同步中」占位卡片
```

## 验收行为（E2E 锚点）

> 以下行为以用户操作路径表达，用于生成 E2E 测试。

### 行为 1: 端点正常时无告警
1. 用户在默认配置（指向 ws://v2note.online）下打开 App
2. 主页加载完成后停留 5 秒
3. 主页顶部不出现红色同步告警条幅
4. 用户录音后时间线出现新日记卡片（非「同步中」状态）

### 行为 2: 端点错配时显示告警 + 录音保留本地
1. 用户通过开发者控制台执行 `localStorage.setItem('voicenote:gatewayUrl', 'ws://192.0.2.1:3001')` 后重启 App
2. 主页顶部出现红色告警条幅，主文案包含「同步通道异常」
3. 用户录音并松手 → 时间线出现带「同步中」小圆点的卡片
4. 用户关闭 App 重新打开 → 该卡片仍在时间线
5. 用户在控制台执行 `localStorage.removeItem('voicenote:gatewayUrl')` 恢复默认地址 → 重启 → 告警消失，「同步中」卡片几秒内变为正常日记

### 行为 3: 告警条幅上的「重试」按钮
1. 用户在告警状态下点击条幅「重试」按钮
2. 按钮短暂出现「检查中」loading 态
3. 如果服务恢复，告警消失；否则告警保持

### 行为 4: 自动恢复（regression: 联动）
1. 用户在告警状态下进行任意捕获操作
2. 后台 sync-orchestrator 推送成功
3. 告警条幅在 1 秒内自动消失，无须用户点击

## 边界条件

### 探针判定矩阵

| HTTP 响应 | 判定 | reason 文案（仅控制台 / 调试展示） |
|---|---|---|
| 2xx | ok | — |
| 3xx | ok（沿用 fetch 自动跟随）| — |
| 401 / 403 | ok（鉴权问题不算通道异常）| — |
| 404 | unreachable | "服务端未部署 /health" |
| 5xx | unreachable | `服务端错误 ${status}` |
| TCP RST / DNS fail / fetch reject | unreachable | "无法连接服务器" |
| 3 秒超时 | unreachable | "连接超时" |

### 其他边界

- [ ] env 完全未设置 → 沿用 `ws://localhost:3001` 默认值，dev 体验不变
- [ ] 仅设 WS、未设 HTTP → HTTP URL 自动派生（向后兼容 v0.3.x）
- [ ] 仅设 HTTP、未设 WS → 使用 `ws://localhost:3001` 作为 WS 默认并 console.warn，不阻塞 App 启动
- [ ] localStorage 覆盖 WS 但未覆盖 HTTP → HTTP 仍按 env 走（独立优先级）
- [ ] 探针处于 SSR 阶段（无 window）→ 跳过，不抛错
- [ ] Capacitor webview mixed-content：plain ws/http 同源时无问题；切到 https 时需另配 `capacitor.config.ts` 的 `androidScheme`，**不在本 fix 范围**
- [ ] 用户在告警状态下完全没操作（也不点重试），通道一直异常 → banner 持续显示，不超时消失

## 接口约定

### env / localStorage 优先级

```
WS URL:
  localStorage["voicenote:gatewayUrl"]
  > process.env.NEXT_PUBLIC_GATEWAY_URL
  > "ws://localhost:3001"

HTTP URL:
  localStorage["voicenote:gatewayHttpUrl"]
  > process.env.NEXT_PUBLIC_GATEWAY_HTTP_URL
  > 从 WS URL 派生（ws://→http://, wss://→https://）
```

### 健康探针返回结构

```typescript
type GatewayHealthState =
  | { status: "unknown" }                                                          // 初始或探针未跑
  | { status: "checking" }                                                         // 探针进行中
  | { status: "ok"; checkedAt: number }
  | { status: "unreachable"; httpBase: string; reason: string; checkedAt: number };
```

### 探针请求细节

- 方法：`GET ${httpBase}/health`
- Headers：无认证
- credentials：`omit`
- 超时：3 秒（AbortController）
- 启动期由 SyncBootstrap 调用一次；用户点重试时再调一次

### 与 sync-orchestrator 的双向联动

- **sync-orchestrator → banner**：每次推送成功 → 调用 `markGatewayHealthy()` 将 `gatewayHealth.status` 切到 `ok`（场景 1.5 的实现基础）
- **sync-orchestrator → banner**：每次推送因连接错误失败（network / push_timeout，**不包括** 401/403/422）→ 调用 `markGatewayUnreachable(reason)`
- **banner → sync-orchestrator**：banner 不直接调度同步；状态变更只用于显示

### Banner 文案规范

- `ok` / `unknown` / `checking`：不渲染 banner
- `unreachable`：
  - 主文案："同步通道异常"
  - 副文案："服务器地址或网络异常，点击重试或前往设置检查"
  - 按钮：「重试」（点击后变「检查中」直至探针返回）
  - **不在 banner 上展示完整 httpBase 与 reason**（避免移动端溢出 + 内网信息泄露）；完整诊断信息只写入 `console.warn`，便于开发者排查

## 实施清单

- [ ] `shared/lib/gateway-url.ts`：加入 `NEXT_PUBLIC_GATEWAY_HTTP_URL` 与 `STORAGE_HTTP_KEY` 解析，导出独立的 `getGatewayHttpUrl()` 优先级链
- [ ] `shared/lib/gateway-health.ts`（新增）：`probeGatewayHttp()` + `GatewayHealthState` 类型 + `markGatewayHealthy()` / `markGatewayUnreachable()` 钩子
- [ ] 全局 sync 状态：在 `components/sync/` 现有模块中扩展 `gatewayHealth` 字段 + 状态更新动作（不新建 store）
- [ ] `shared/lib/sync-orchestrator.ts`：在推送成功 / 连接类失败时联动调用 `markGatewayHealthy` / `markGatewayUnreachable`
- [ ] `components/layout/sync-status-banner.tsx` 或等效：unreachable 分支渲染 + 重试按钮
- [ ] `components/sync-bootstrap.tsx`：挂启动期 `probeGatewayHttp()` 一次
- [ ] `.env.local`：改为 `ws://v2note.online`（**已在本会话完成**）
- [ ] `README.md`：增加 endpoint 配置矩阵章节（WS / HTTP / dev / prod 四种）
- [ ] `specs/recording-resilience.md`：1.4 节末尾补充 "1.4.4: App 启动时检查同步通道（详见 fix-gateway-url-mismatch.md）"
- [ ] 单元测试：
  - `shared/lib/gateway-url.test.ts`：HTTP override / env 解析 / localStorage 优先级
  - `shared/lib/gateway-health.test.ts`：探针判定矩阵全分支 + 超时 + markHealthy/markUnreachable 联动
  - `shared/lib/sync-orchestrator.test.ts`（追加）：推送成功调用 markHealthy；网络失败调用 markUnreachable；401 不调用
  - `components/layout/sync-status-banner.test.tsx`：unreachable 分支渲染 + 重试按钮回调 + ok 时不渲染
- [ ] E2E：`e2e/fix-gateway-url-mismatch.spec.ts` 覆盖行为 1~4

## 回归保护

测试用例 describe 块统一标注 `regression: fix-gateway-url-mismatch`。任何修改 gateway-url 优先级、健康探针逻辑、banner 显示策略的 PR 都必须保留此 spec 的测试。
