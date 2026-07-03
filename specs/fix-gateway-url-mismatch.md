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

### 场景 1.6: 告警显示期间顶栏可正常操作（regression: 2026-07-03 现场）

```
假设 (Given)  主页正在显示「同步通道异常」告警条幅
当   (When)   用户点击顶栏的「待办」标签 / 「AI 聊天」按钮 / 侧边栏按钮
那么 (Then)   对应操作正常响应（视图切换 / 聊天打开 / 侧边栏展开）
并且 (And)    告警条幅不遮挡任何可交互控件（顶栏可见且可点击，条幅与顶栏各占独立空间）
```

**布局方案（实施约定）**：banner 挂在 `app/layout.tsx`，而各页面顶栏是各自独立
`fixed top-0`（`app/page.tsx` 主顶栏、`app/home/page.tsx`、`app/map/page.tsx`、
`app/goals/page.tsx`）——banner 改为 in-flow 占位**不会**推动这些脱离文档流的顶栏。
采用 **CSS 变量方案**：banner 显示时把自身实际高度写入根节点 `--sync-banner-height`
（隐藏时为 0），各 fixed 顶栏的 `top` 消费该变量偏移。约定：
- banner 自身仍 fixed，但 `top` 需叠加 `safe-area-inset-top`（Android 状态栏/刘海）
- 同一时刻至多渲染一条 banner（现有单条早返回逻辑升级为 invariant，写测试保护）
- unreachable / offline / ws-unavailable 三态统一走该高度变量模型，避免多路径分裂
- 接受 banner 出现/消失时内容位移（与系统级网络提示条行为一致）

### 场景 1.7: 探针误报后任意成功请求即自愈（regression: 2026-07-03 现场）

```
假设 (Given)  启动探针失败（如 /health 被误配置），告警条幅显示中
当   (When)   应用随后成功加载了任何数据（时间线 / 待办 / 简报正常显示出内容）
那么 (Then)   告警条幅自动消失（数据能加载说明 HTTP 通道实际正常）
并且 (And)    后续请求连续 2 次网络类失败时告警条幅重新出现
```

> 失/愈判定矩阵与双出口不变量见下方「接口约定 → 1.7 失/愈判定矩阵」。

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

### 行为 5: 告警显示时顶栏可正常操作（场景 1.6）
1. 用户在告警条幅显示的状态下点击顶栏「待办」标签
2. 视图切换到待办（时段分组可见），条幅仍显示且不遮挡顶栏
3. 用户点击「AI 聊天」按钮 → 聊天界面打开（「路路」标题可见）
4. 用户返回后点击侧边栏按钮 → 侧边栏展开（「退出登录」可见）

### 行为 6: 探针误报后数据请求成功即自愈（场景 1.7）
1. 环境模拟事故现场：健康探针地址不可达 + 数据接口也不可达 → 打开 App 出现告警条幅
2. 数据接口恢复（探针地址仍不可达），用户点击「待办」标签触发数据加载
3. 数据加载成功后告警条幅自动消失（无须点重试）
4. 数据接口再次全部中断，用户连续进行 2 次触发网络请求的操作（如切换标签/日期）
5. 告警条幅重新出现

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

### 1.7 失/愈判定矩阵（实施约定，必须与探针判定矩阵对齐）

- **自愈（立即，无防抖）**：只要收到 HTTP 响应且 status ∈ 2xx/3xx/401/403/业务 4xx
  （400/404/409/422）→ `markGatewayHealthy()`。注意 `api.ts` 对 `!res.ok` 会 throw，
  heal 判定基于「收到响应 + status 分类」，**不是**「request() 未抛错」
- **失败（防抖，连续 N=2 才升级）**：网络 reject / 超时 / 5xx → 计数 +1；
  连续 2 次 → `markGatewayUnreachable(getGatewayHttpUrl(), reason)`；任何 heal 信号清零计数
  （注意真实签名是 `(httpBase, reason)`，非 `(code, message)`）
- 5xx 既不 heal 也计入失败（与探针矩阵一致）
- **双出口不变量**：网关 HTTP 请求只允许走 `shared/lib/api.ts` 的 `request()` 或
  `sync-orchestrator` 的推送 fetch，两处都必须维护健康信号；禁止绕过的裸 fetch
- **与 2.4 正交**：2.4（WS 正常 + HTTP 真故障）下所有 HTTP 请求失败 → heal 永不触发，
  banner 正确保持；此正交性必须有回归测试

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

- [x] `shared/lib/gateway-url.ts`：加入 `NEXT_PUBLIC_GATEWAY_HTTP_URL` 与 `STORAGE_HTTP_KEY` 解析，导出独立的 `getGatewayHttpUrl()` 优先级链
- [x] `shared/lib/gateway-health.ts`（新增）：`probeGatewayHttp()` + `GatewayHealthState` 类型 + `markGatewayHealthy()` / `markGatewayUnreachable()` 钩子
- [x] 全局 sync 状态：在 `components/sync/` 现有模块中扩展 `gatewayHealth` 字段 + 状态更新动作（不新建 store）
- [x] `shared/lib/sync-orchestrator.ts`：在推送成功 / 连接类失败时联动调用 `markGatewayHealthy` / `markGatewayUnreachable`
- [x] `components/layout/sync-status-banner.tsx` 或等效：unreachable 分支渲染 + 重试按钮
- [x] `components/sync-bootstrap.tsx`：挂启动期 `probeGatewayHttp()` 一次
- [x] `.env.local`：改为 `ws://v2note.online`（已完成，后调整为 WS 直连 IP:3001 + HTTP 走域名）
- [ ] `README.md`：增加 endpoint 配置矩阵章节（WS / HTTP / dev / prod 四种）
- [x] `specs/recording-resilience.md`：1.4 节末尾补充 "1.4.4: App 启动时检查同步通道（详见 fix-gateway-url-mismatch.md）"
- [x] 单元测试：
  - `shared/lib/gateway-url.test.ts`：HTTP override / env 解析 / localStorage 优先级
  - `shared/lib/gateway-health.test.ts`：探针判定矩阵全分支 + 超时 + markHealthy/markUnreachable 联动
  - `shared/lib/sync-orchestrator.test.ts`（追加）：推送成功调用 markHealthy；网络失败调用 markUnreachable；401 不调用
  - `components/layout/sync-status-banner.test.tsx`：unreachable 分支渲染 + 重试按钮回调 + ok 时不渲染
- [x] E2E：`e2e/fix-gateway-url-mismatch.spec.ts` 覆盖行为 1~4

### 2026-07-03 追加（场景 1.6 / 1.7，本次现场发现）— ✅ 已实现

- [x] `components/layout/sync-status-banner.tsx`：banner 高度写入 `--sync-banner-height` CSS 变量（隐藏时 0）；safe-area 用 paddingTop 纳入盒模型（使 offsetHeight 含刘海高度，Phase3 审查修正）；三态统一该模型；单条 invariant
- [x] 顶栏消费 `--sync-banner-height` 偏移：`app/page.tsx` 主顶栏（workspace-header）、`app/map/page.tsx` toolbar。注：`app/home/page.tsx` 是设计稿 mockup、`app/goals/page.tsx` 无 fixed/sticky 顶栏，均无需改（实施时核实）
- [x] `shared/lib/api.ts` `request()`：失/愈钩子已挂（heal 泛化为「收到响应且 status<500」；heal 前先排除 WebView 拦截页 HTML-200——计失败而非自愈，Phase3 审查修正；AbortError 不计失败）
- [x] `shared/lib/gateway-health.ts`：探针振荡防护——探针 unreachable 结果不覆盖探针启动后出现的更新 heal 信号（防止 /health 误配时「重试」按钮反复拉起假警报，Phase3 审查修正）
- [x] 单元测试 18 个（api 11 + banner 5 + gateway-health 2），含 1.7↔2.4 正交回归、HTML-200 拦截页、振荡防护
- [x] E2E 行为 5 / 行为 6 通过（2026-07-03 实测；行为 6 三段式复刻事故现场）

### 遗留（不在 1.6/1.7 范围，待另行处理）

- [ ] **E2E 行为 2 既有缺口**：`data-testid="capture-syncing-indicator"` 从未在生产代码实现——时间线缺少渲染 captureStore pending 条目为「同步中」占位卡片的逻辑（或 testid 与实际实现不符）。场景 1.3 声称与 fix-cold-resume-silent-loss 场景 3.2 对齐，需核实该实现的真实形态后修正测试或补实现。行为 3/4 在 serial 链中被行为 2 阻塞。
- [ ] token refresh（`shared/lib/api/auth.refreshToken`）是绕过健康信号的第三个 fetch 出口，违反双出口不变量，待收敛
- [ ] 并发请求下失败计数的语义是「在途未愈失败数」而非严格时间序「连续」，极端并发下可能产生 unreachable 瞬时闪烁；如成为实际问题再收紧
- [ ] `README.md` endpoint 配置矩阵（原清单遗留）

## 回归保护

测试用例 describe 块统一标注 `regression: fix-gateway-url-mismatch`。任何修改 gateway-url 优先级、健康探针逻辑、banner 显示策略的 PR 都必须保留此 spec 的测试。
