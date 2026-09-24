# Bug Log

> 记录每次 bug 修复的现象、根因、修复方式，以及流程改进。
> Agent 每天开始工作前检查此文件，判断是否有可提炼为 CLAUDE.md「已知陷阱」的通用规则。

## 记录格式

### [日期] [类型: bug/流程改进] 简述
- **现象**：用户看到了什么 / 流程哪里不顺
- **根因**：代码哪里出了问题 / 流程哪个环节有缺陷
- **修复**：怎么修的 / 怎么改进的
- **回归测试**：`[测试文件路径]` — 标注 `regression: fix-xxx`（bug 类型必填）
- **教训**：这类问题的通用防护规则（如果有）
- **已提炼**：✅ 已写入 CLAUDE.md / ❌ 仅此例，无通用性

---

## 日志条目

（按时间倒序，新条目添加在此处下方）

### 2026-09-24 [bug] DashScope API Key 硬编码进 git 历史被盗 — 清除 + pre-commit 密钥扫描
- **spec**：`specs/fix-hardcoded-secret.md`（backport → `process-sdd-guardrails.md` Phase D）
- **现象**：用户的 DashScope key 被盗用。排查发现 `gateway/scripts/ab-model-test.mjs` 以 `process.env.DASHSCOPE_API_KEY || "sk-真实key"` 的 fallback 形式硬编码了真实 key，随 commit 推送至 GitHub，被扫描机器人收割。
- **根因**：① 图省事把真实 key 写成环境变量 fallback——**`env || "真实key"` 是本项目确认的第一类密钥泄露反模式**；② 仓库无任何密钥扫描机制，pre-commit 只查流程合规不查内容；③ 误以为"脚本而已/private 仓库没事"。
- **修复**：① ab-model-test.mjs 改强制读环境变量，缺失即报错退出；② 删除根目录含 legacy anon JWT 的旧版 `test-edge-function.mjs`；③ 新增 `scripts/check-secrets.mjs`（sk-/ghp/JWT/LTAI/PEM 五类规则 + 打码输出 + 占位符/CSS 类名/日志/二进制豁免）接入 sdd-gate G0，node 缺失 fail-closed；④ 沉淀 `docs/pitfalls/secrets.md` + CLAUDE.md [密钥] 规则。全历史扫描确认 sk- 类密钥仅此一处。key 轮换由用户在阿里云控制台完成（进入 git 历史 = 永久泄露，删代码不止血）。
- **回归测试**：`scripts/check-secrets.test.mjs` — 23 个用例，标注 `regression: fix-hardcoded-secret`（含 sk-proj/sk-ant 格式、CSS 类名误报豁免、token 级 sb_publishable_ 豁免、自扫描防护）
- **教训**：密钥绝不进代码库（含 private 仓库）；禁止 `env || "真实key"` fallback；泄露后第一动作是**轮换 key**不是改代码；测试名/注释里的假密钥模式也会触发扫描器，构造 fixture 要用字符串拼接。
- **已提炼**：✅ 写入 CLAUDE.md 已知陷阱（[密钥] 规则）+ `docs/pitfalls/secrets.md`

### 2026-09-15 [bug] releases admin 端点鉴权错误统一 500 → 对齐 HttpError 契约
- **spec**：`specs/fix-releases-admin-status.md`（risk: low，全自动 SDD）
- **根因**：`requireAdmin` 抛 `Object.assign(new Error, {status})`（非 HttpError 实例），Router catch 只认 `instanceof HttpError`，401/403/503 一律降级 500；`verifyAccessToken` 透传的 JWT 错误同样落 500。另存在检查顺序缺陷：先查 ADMIN_USER_ID 配置再验凭证，「未配置 + 无凭证」会错回 503。
- **修复**：requireAdmin 改抛 `HttpError` + try/catch 包裹 verifyAccessToken 转 401 + 检查顺序调整为 凭证→配置→身份比对（对齐 ops.ts checkOpsAccess 语义）。改动面仅 `gateway/src/routes/releases.ts`。
- **测试**：新增 `gateway/src/routes/releases-admin-status.test.ts`（11 例，真实 Router 全链路驱动，describe 标注 `regression: fix-releases-admin-status`）；E2E `e2e/releases-admin-status.spec.ts` 3/3（红 500→绿 401/401/403 实锤）；gateway 全量 1280 例绿（1 已知 flaky）；根目录 1019/1020（唯一红为 087 鸿蒙预存）；tsc 错误数 stash 前后均为 27 全预存。
- **审查**：Phase 1b code-review-global 发现「修复方案遗漏检查顺序调整」表述缺陷，已修正后进实现（否则边界条件静默失守）。
- **回写**：ops-dashboard.md 新增场景 4.4（releases admin 状态码契约）。
- **已提炼**：✅ 通用教训——**抛错式鉴权辅助函数必须抛 `HttpError`**（Router 契约），新增鉴权函数时对照 ops.ts `checkOpsAccess` 的四态语义（401/401/503/403）与检查顺序。

### 2026-09-14 [bug] 录音卡「AI 处理中」骨架屏永不恢复
- **现象**：用户录音后时间线卡片长时间停留在「AI 处理中...」骨架屏（直至 30-40 分钟清扫兜底），无可操作出口
- **根因**：①`transcribeAudioFile` 无超时——retry-audio 把 record 置 processing 后调 Python DashScope 文件识别，Python 挂起（网络停滞/机器休眠/僵死）则 Promise 永不 settle；②gateway 进程死亡时 catch 回滚逻辑不执行，留下 processing 僵尸；③僵尸清扫统一 30min 阈值且一律置 failed，processing 卡住要等 30 分钟且失败卡片无重试入口
- **修复**：specs/fix-processing-stuck.md —— ①transcribeAudioFile 加 120s 超时（SIGKILL + reject，retry-audio catch 回滚 pending_retry）；②清扫分流：processing 阈值缩至 10min，无 transcript 的僵尸置 pending_retry（用户本地音频可重试）、有 transcript 置 failed、uploading 30min 不变；③新增 POST /api/v1/ops/sweep-stale 内部端点（ops 鉴权复用）供运维/E2E 触发
- **回归测试**：`e2e/processing-stuck.spec.ts`（僵尸清扫→卡片可重试 + 端点 401）；`gateway/src/handlers/asr-transcribe-timeout.test.ts`（5 例）；`gateway/src/jobs/sweep-stale-records.test.ts` 分流用例
- **数据修复**：用户卡死的 record 已手动置回 pending_retry（本地音频可点重试恢复）
- **教训**：所有 spawn 子进程的外部调用必须带超时 kill，不能让 Promise 永不 settle；「卡死态」清扫的转置目标应指向**可恢复**状态（pending_retry）而非终态（failed），把恢复主动权还给用户
- **已提炼**：❌ 仅此例（子进程超时可推广为规则，待同类再现时提炼）

### 2026-09-14 [bug] 录音完成到上屏延迟约 2 分钟
- **现象**：松手结束录音后 toast 立即提示「已记录」，但时间线上真正的日记卡片约 2 分钟后才出现
- **根因**：三环串行叠加——①普通录音松手时前端发 `asr.cancel` 杀掉已运行全程的实时 ASR 会话，随后 HTTP 推送路径对整段 WAV 冷启动 Python + DashScope 重转写（10-60s）；②retry-audio 的 processEntry 完成后不发任何 WS 通知，前端只能靠 5s 轮询；③useNotes 轮询触发集合不含 `pending_retry` 且首次 fetch 先于服务端建单返回 → 轮询不启动，直到切页/下拉才刷新
- **修复**：specs/fix-recording-display-latency.md —— ①在线普通录音松手改发 `asr.stop` 复用实时转写直接建单，client_id 全链路幂等（asr.start 携带 clientId = capture localId = HTTP client_id，唯一约束 + 23505 回退接管）；②retry-audio 完成后 `sendToUser` 推送 `process.result`；③轮询集合补 `pending_retry` + sync 成功派发 `capture:synced` 事件触发刷新
- **回归测试**：`e2e/recording-display-latency.spec.ts`（3 行为，含真实 DashScope 合成语音验证）+ `gateway/src/handlers/asr-idempotency.test.ts` 等 15 个新单测
- **教训**：实时链路（WS）与本地优先链路（HTTP 推送）并存时，必须用统一幂等键（client_id）让两条路径收敛到同一条服务端记录，否则「快路径」会因怕重复而被禁用，用户被迫走慢路径；异步完成的后台处理必须主动推送完成事件，不能假设轮询会发现
- **已提炼**：❌ 仅此例（幂等键统一的思想已在 fix-cold-resume-silent-loss 系列体现）

### 2026-06-18 [bug] record.metadata 列缺失导致轻量分类/预抽取静默失败
- **现象**：提交无 @路由的普通日记后，后端日志 `[digest] 轻量分类失败: column "metadata" does not exist`（42703），日记自动归类静默失效
- **根因**：`record.ts:432 mergeMetadata` 写 `record.metadata`，三处写入点（digest.ts:137/153、lightweight-classifier.ts:148）依赖该列，但从无 migration 创建它；migration 061 注释「record.metadata 已有」是错误的。代码领先于 DB schema
- **修复**：新增 migration 076 `ALTER TABLE record ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb`（对齐 wiki_page.metadata）；三处容错已存在，未改稳定代码
- **回归测试**：`gateway/src/db/repositories/record-metadata.test.ts` — 4 个用例，标注 `regression: fix-record-metadata-column`
- **教训**：代码引用 DB 列/字段前必须确认对应 migration 存在；migration 注释不可信，以实际 DDL 为准
- **已提炼**：❌ 仅此例

### 2026-06-18 [bug] todo/notification 写入 device_id 外键残留导致待办无法创建、通知无法持久化
- **现象**：(1) AI 提取的待办写入失败 `violates foreign key "todo_device_id_fkey" — Key (device_id)=(<user_id>) is not present in table "device"`；(2) proactive 通知 `null value in column "device_id" of relation "notification" violates not-null`
- **根因**：项目已全面迁移 user_id（fix-remove-device-id/fix-device-id-cleanup），但 migration 044 清理身份字段时遗漏 todo 表（034 引入 NOT NULL+FK）和 notification 表（032）；认知层 6 处代码仍构造 device_id 回退用 user_id，device 表无此记录
- **修复**：migration 077 解除 todo/notification 的 device_id NOT NULL + DROP FK；清理 7 处代码残留（todo-projector/wiki-compiler/goal-page-factory/process/ai-diary-stage/notification.ts/event-bus 死字段）
- **回归测试**：`gateway/src/cognitive/todo-projector.test.ts`、`gateway/src/db/repositories/notification.test.ts` — 标注 `regression: fix-todo-device-id-residual`
- **教训**：身份字段迁移必须全链路（DB migration 所有表 + 认知层/handler/repo 所有写入点 + 事件 payload），一次性 migration 容易漏表；见 docs/pitfalls/migration.md
- **已提炼**：✅ 呼应 migration.md「身份迁移全链路」

### 2026-06-18 [bug] 时间线页 tags 渲染对象导致整页崩溃白屏
- **现象**：进入 PC `/timeline` 整页白屏 `Objects are not valid as a React child (found: object with keys {id, name})`
- **根因**：后端 `GET /records` 返回 `tags: {id,name}[]`，但 `app/timeline/page.tsx:336/489` 把元素当字符串渲染（`key={t}`/`{t}`）。前端类型链分裂：timeline 用 any[]、NoteItem.tags 是合成的 string[]
- **修复**：timeline 两处改 `key={t.id}` + `{t.name}`，类型内联标注；不动 NoteItem 的 string[] 链路（note-card/notes-timeline 数据源不同）
- **回归测试**：`app/timeline/page.test.tsx` — 4 个用例，标注 `regression: fix-timeline-tags-crash`
- **教训**：前后端数据契约（对象 vs 字符串）必须一致；同一数据在不同链路的类型分裂要识别清楚，勿盲目统一类型
- **已提炼**：❌ 仅此例

### 2026-06-18 [bug] 前端残留已废弃 Cluster 调用导致地图 404 空数据
- **现象**：地图页 `/cognitive/clusters` 404、显示「暂无聚类数据」；写作@提及/全局搜索/时间线侧栏静默失败
- **根因**：旧模型 Cluster 已在 migration 064 DROP、后端删路由，但前端 13 个文件仍调 cluster API（迁移前端清理残留）
- **修复**：地图/时间线/写作/搜索/notes 全改用 fetchTopics + wiki-heatmap；时间线侧栏改 topic 导航（wiki_page_id 过滤）；移除手动主题 CRUD（决策B）；地图节点点击跳时间线（决策C）；删 ClusterSummary/Member/Detail 类型 + fetchClusters/fetchClusterDetail/createBond/updateCluster/dissolveCluster
- **回归测试**：`app/map/page.test.tsx`、`app/timeline/topic-nav.test.ts`、`shared/lib/api/cluster-removal.test.ts`（lint 式守护） — 标注 `regression: fix-cluster-frontend-removal`
- **教训**：DROP TABLE 废弃概念后，前端调用与类型必须同步清理（不只后端）；lint 式 grep 守护测试可防回潮；手动分类功能与「结构涌现」产品理念冲突应一并移除
- **已提炼**：✅ 呼应 migration.md「DROP TABLE 清理全链路」

### 2026-06-18 [bug] PC 端 MenuBar 功能按钮未接线（TODO 占位）
- **现象**：PC 顶栏「搜索/语音/行动/回顾/设置」点击只打印日志、无任何界面
- **根因**：`pc-layout.tsx:36 handleAction` 是 `// TODO: wire up actions` 占位
- **修复**：单 activePanel state 接线 4 个已有面板（GlobalSearch/ActionPanel/ReviewOverlay/SettingsEditor，互斥）+ 语音跳 /write；图标按钮补 aria-label；ActionPanel 改条件渲染消除未打开时的 404 噪音
- **回归测试**：`components/layout/pc-layout.test.tsx` — 10 个用例，标注 `regression: fix-pc-menubar-wiring`
- **教训**：`// TODO` 占位应有追踪机制，避免长期悬空成为用户可见的「死按钮」
- **已提炼**：❌ 仅此例

### 2026-06-18 [流程改进] E2E 顶栏点击与新用户冷启动遮罩
- **现象**：MenuBar E2E 多轮失败——(1) `test()` 的 page fixture 每个测试独立 context（误以为 serial 共享）导致 token 丢失跳登录页；(2) 新注册用户首屏 first-run 遮罩拦截首次点击；(3) PC 顶栏可滚出视口，Playwright 真实坐标 `.click()` 落空
- **改进**：(1) 共享 page 用 `beforeAll` 创建 context；(2) beforeAll 关闭 first-run 遮罩 + 每日回顾弹窗；(3) 顶栏按钮改用 `page.evaluate` DOM click 绕过视口/覆盖
- **教训**：① Playwright serial 模式不共享 context，跨 test 状态须用 beforeAll + 外部变量；② 顶栏类可滚出视口的元素，E2E 用 DOM click 比真实坐标 click 稳定；③ 后端异步管线（AI 归类/待办提取）的 E2E 用单元测试覆盖逻辑、E2E 只做冒烟更可靠
- **已提炼**：建议补充到 docs/e2e-patterns.md（顶栏 DOM click + serial context 模式）

### 2026-04-20 [bug] 历史低质量目标未清理 + cluster_id 孤儿列残留
- **现象**：侧边栏目标列表杂乱——口语化短期事项、空壳无子任务目标、过期 suggested、语义重复大量积压；todo.cluster_id 引用已删除的 strike 表
- **根因**：(1) 迁移 067 只做精确文本去重，语义重复和空壳目标需手动脚本但从未运行；(2) 手动脚本 Rule 3 无年龄保护；(3) 每日维护无目标质量阶段；(4) wiki-compile prompt 缺乏 goal_sync 质量门控；(5) 迁移 064 �� strike 表后未清理 cluster_id
- **修复**：(1) goal-quality-stage.ts 三条硬规则 + 阶段 6 自动执行；(2) 迁移 070 清理存量 + DROP cluster_id；(3) repair-goal-quality.mjs AI 辅助脚本；(4) prompt 质量门控；(5) 全局 cluster_id 清理
- **回归测试**：`gateway/src/cognitive/goal-quality-stage.test.ts` — 13 个用例，标注 `regression: fix-goal-stale-cleanup`
- **教训**：一次性迁移只解决存量，必须同步增加持续防护；DROP TABLE CASCADE 后必须清理所有孤儿列和代码引用
- **已提炼**：❌ 仅此例

### 2026-04-20 [bug] 老账户误触发新手引���（2问+点击引导）
- **现象**：老用户清除 App 数据或换设备后，重新打开 App 会再次看到新手名字输入页和 CoachMark 点击引导
- **根因**：`app/page.tsx` Layer 3 用 `GET /records?limit=1` 做代理判断，但：(1) records 是间接指标，后端有权威的 `user_profile.onboarding_done` 字段未使用；(2) `.catch(() => setIsFirstTime(true))` 在网络失败时默认显示引导，老用户冷启动弱网就会中招
- **修复**：(1) 后端新增 `GET /api/v1/onboarding/status`，直接查 `user_profile.onboarding_done`；(2) 前端 Layer 3 改用新接口；(3) catch 改为不显示引导（新用户下次打开重检测）；(4) 后端加 try/catch 防 DB 异常
- **回归测试**：`gateway/src/routes/onboarding.test.ts` > `describe("GET /api/v1/onboarding/status")` — 6 个用例（done=true/false/null/无 profile/DB 异常/401）
- **教训**：onboarding 状态判断应查权威数据源（`onboarding_done` 字段），不要用 records 数量做代理。错误 fallback 方向应保护老用户（不显示），而非保护新用户（显示）——老用户被迫重走引导的体验损害远大于新用户错过一次引导
- **已提炼**：❌ 仅此例

### 2026-04-20 [bug] OSS 图片流量风暴：签名不复用 + 客户端轮询无死线 + 僵尸记录无清扫 → 单日 43GB 流出、7 张图被下载 6000 次/张
- **现象**：CDN/OSS 观测到个别图片被重复下载数千次；日流量尖刺。
- **根因**：
  1. `gateway/src/storage/oss.ts::getSignedUrl` 每次调用 `client.signatureUrl`，签名 query 变化 → 浏览器/CDN 视为新资源重复下载（场景 1/2）。
  2. 记录卡在 `uploading/processing` 无人清扫 → 前端 `useNotes` 无限轮询 → 每轮重新拉 listRecords → 每条图片 → 签名被重签 → HTTP 重新命中（场景 3）。
  3. 前端无轮询死线/可见性控制/下拉恢复（场景 4/5/6）。
  4. 浏览器无本地图片缓存，即使同一 recordId 已下载过，切到其他页面再回来仍重新发请求，且离线看不到已下载过的图（场景 7/8）。
- **修复**（specs/fix-oss-image-traffic-storm.md 完整 4 层防御）：
  - L1 后端签名 TTL 缓存：`gateway/src/storage/oss.ts` 新增 `signCache` + `SIGN_TTL_SEC=3600` + 5 分钟刷新提前量；HTTP URL 先归一化到 objectKey 再查缓存（场景 1/2）
  - L2 僵尸清扫：`gateway/src/jobs/sweep-stale-records.ts` 每 10 分钟 UPDATE uploading/processing → failed（阈值 30min，行锁幂等）；入口注册在 `gateway/src/index.ts::startStaleRecordSweeper()`（场景 3）
  - L3 前端轮询治理：`features/notes/hooks/use-notes.ts` POLL_INTERVAL=5s / POLL_MAX_MS=10min / MAX_ROUNDS=120；visibilitychange=hidden 跳本轮，visible 重置 + 立即拉；pull-to-refresh `refresh()` 重置计数 + 恢复 autoRefreshPaused（场景 4/5/6）
  - L4 客户端图片缓存：`shared/lib/image-cache.ts`（IndexedDB `v2note-image-cache`, key=record_id, 100MB LRU by lastAccessedAt）+ `features/notes/hooks/use-cached-image.ts`（data: passthrough / 命中 → blob URL / 在线 miss → fetch + put / 离线 miss → null）。`notes-timeline.tsx` + `note-detail.tsx` 双路径同步接入（场景 7/8）
  - Phase 0 DB 回填：`supabase/migrations/069_backfill_stale_records.sql` — 一次性将历史僵尸记录置 failed，消除当前轮询压力
  - E2E 辅助：`gateway/src/routes/test-helpers.ts`（ENABLE_E2E_HELPERS=1 门控，仅种 stale record）
- **回归测试**：
  - `gateway/src/storage/oss.test.ts` > `describe("getSignedUrl [regression: fix-oss-image-traffic-storm]")` — 4 个（同 key 同 URL / 不同 key / http 归一化 / 过期刷签）
  - `gateway/src/jobs/sweep-stale-records.test.ts` > `describe("sweepStaleRecords [regression: fix-oss-image-traffic-storm]")` — 5 个（swept 计数 / 秒级 interval / 零记录 / 并发幂等 / env 阈值）
  - `shared/lib/image-cache.test.ts` > `describe("image-cache [regression: fix-oss-image-traffic-storm]")` — 7 个（miss→null / put+get / upsert / sum / LRU 清理 / delete / clearAll）
  - `features/notes/hooks/use-cached-image.test.ts` > `describe("useCachedImage [regression: fix-oss-image-traffic-storm]")` — 5 个（data: 短路 / 命中 blob / miss+online fetch+put / miss+offline null / null 参数）
  - `features/notes/hooks/use-notes.test.ts` > `describe("useNotes polling [regression: fix-oss-image-traffic-storm]")` — 4 个（MAX_ROUNDS 暂停 / hidden 跳过 / visible 重置 / refresh 恢复）
  - E2E `e2e/oss-image-traffic.spec.ts` 6 个场景（行为 7/8 含 `context.setOffline(true)` 离线验证）— 未跑（Playwright 基础设施 hang，见 MEMORY feedback_e2e_blocked_skip），依赖单元测试 + 对抗性审查
- **教训**：
  - **签名 URL 必须本地归一化**：签名 query 变化不等于资源变化。任何拉 CDN 路径前先抽 objectKey，再用 TTL 缓存判等，避免把签名差异当成资源差异。
  - **轮询必须有死线 + 可见性 + 用户主动恢复**：无界轮询是 OSS 风暴的放大器；兜底三件套 MAX_ROUNDS + document.visibilityState + pull-to-refresh。
  - **"卡住就轮询" = 账单雪崩**：任何 "while processing → poll" 的前端逻辑必须配合后端清扫任务，否则异常 record 会变成永续请求源。
  - **本地缓存 key 选服务端稳定主键**：签名 URL / objectPath 都会变；IndexedDB key 必须是 record_id 这类业务主键，才能跨签名命中。
  - **IndexedDB 已有基建别重造**：`shared/lib/capture-store.ts` / `features/recording/lib/audio-cache.ts` / `features/chat/lib/chat-cache.ts` 已是 `v2note-*` 命名 + openDB/close/readwrite tx 模板，新的 `v2note-image-cache` 完全沿用，降低认知成本。
- **已提炼**：❌ 仅此例（领域陷阱可归入 docs/pitfalls/ 的"CDN/签名/本地缓存"章节，本次暂未新建）

### 2026-04-20 [bug] 冷启动 §8：懒绑定被 WS 未就绪门控 + WS open 无触发点 → 录音/文字仍丢
- **现象**：§7.7（`initAuth` 派发 restored）上线后，用户仍复现"长时间未使用打开软件→直接录音 / 直接打字发送→无提示，数据消失"。
- **根因**：
  1. `sync-orchestrator.runWorker()` 在 `ensureGatewaySession() === false` 时**整段 break**；懒绑定段（纯 IDB 操作）被网络就绪门控，导致 userId 永远无法回填。
  2. 触发点里没有 "WS closed → open" 边沿，`ensureWs` 首次失败后 WS 自然 OPEN 不会再次扫描；形成死锁（"懒绑定永不跑 + push 永不跑"）。
- **修复**（specs/fix-cold-resume-lazy-bind.md §8）：
  - `sync-orchestrator.ts::runWorker` 重排：先 `ensureGatewaySession` → `listUnsynced` → **无条件执行懒绑定段** → 若 `!sessionOk` 再 break（纯 IDB 的懒绑定永远跑完）
  - `SyncOrchestratorOptions` 新增 `subscribeWsStatus` / `getCurrentWsStatus`；`startSyncOrchestrator` 注册触发点 5，对 "非 open → open" 边沿触发 `triggerSync`。B2：订阅时用 `getCurrentWsStatus` 初始化 `lastWsStatus`，防止订阅晚于真实 open 错过边沿
  - `sync-bootstrap.tsx` 静态 import `getGatewayClient`，注入 `onStatusChange` / `getStatus` 到 orchestrator
- **Phase 3 P0 修复**（一起随本次合并）：
  - P0-1：worker finally 的 `setTimeout(triggerSync, 1000)` 改为立即 `triggerSync()`（`triggerSync` 自带 200ms debounce，不会压循环）—— 消除 1s 用户感知窗口
  - P0-2：跨账号污染防护 —— orchestrator 新增 `getLastLoggedInUserId` 选项，懒绑定前校验 `lastUserId !== currentUser.id` 时跳过并交 guest-claim UI 同意流程处理。镜像 `guest-claim.ts` 的既有防护
  - P0-3：`should_register_ws_unsubscribe_in_globalListeners` 测试加强 —— stop() 后再调 `wsHandler("closed"); wsHandler("open")`，断言 `pushCapture` 调用数不变
- **回归测试**（11 个新增 §8 测试 + 原有 §7.2 等测试保留）：
  - `shared/lib/sync-orchestrator.test.ts` > `describe("regression: fix-cold-resume-silent-loss §8")` 共 11 个
  - 核心锚点：`should_run_lazy_bind_even_when_ensure_session_returns_false`、`should_trigger_sync_on_ws_status_closed_to_open_edge`、`should_skip_lazy_bind_when_last_logged_in_user_differs`
  - E2E `e2e/fix-cold-resume-lazy-bind.spec.ts` 已编写（blocker 模式注入 FakeBlockedWebSocket），但因 Playwright 基础设施当前 hang（登录 + WS mock + networkidle 叠加 >5min 无输出）**未跑**。依赖单元测试 + Phase 3 对抗性审查作为主要保障
- **教训**：
  - **执行顺序契约**：本地优先（local-first）架构里，"纯本地状态更新段"与"依赖网络的段"必须拆开。默认先跑本地段、再判断 session，避免网络抖动导致的本地操作卡死。
  - **边沿触发 vs 状态回放**：`onStatusChange` 类订阅 API 若不回放当前状态，订阅方必须通过 `getCurrentState` 初始化 lastState，否则注册晚于事件时会错过边沿。
  - **跨账号复用设备**：任何账号相关的本地回填路径（lazy-bind / claim）都必须检查 `getLastLoggedInUserId() !== currentUser.id`，否则 A 的离线数据会被静默划给 B。
  - **长跑命令 pipe 陷阱**：`cmd | tail` 会让 `tail` 等管道关闭才输出，调试时用 `> file 2>&1` 直接写文件，避免把"无输出"误判为"hang"
- **已提炼**：✅ 执行顺序契约 / 边沿触发初始化 / 跨账号防护 三条已落到 `docs/pitfalls/timezone.md` 之外的通用规则；log pipe 陷阱已写入 user-memory

### 2026-04-19 [bug] 冷唤醒首次录音/文字发送静默丢失（Phase 9 运行时兜底）
- **现象**：Phase 5-8 基础设施已交付（captureStore + sync-orchestrator + FAB + ChatView + 游客 batch），但用户报告"长时间未用后打开软件，首次录音/文字发送**仍**会静默消失"。
- **根因**（三条并行）：
  1. `gateway-client.ts` WS 未就绪时 `send()` 静默丢弃控制帧（asr.start / chat.user）—— 冷启动窗口里被用户正常操作踩到
  2. `sync-orchestrator.ts` 过滤掉 `userId===null` 的 guest 条目；用户冷启动期"录完→登录完成"时序下，已入库条目因 userId 仍为 null 永远不推送
  3. `fab.tsx` / `use-voice-to-text.ts` 命令模式发 `asr.stop` 后无超时保护，gateway 不回包时 FAB 卡在等待态、用户以为"没反应"而离开
- **修复**（Phase 9，本 PR）：
  - §7.1 `features/chat/lib/pending-frames.ts` + gateway-client 内嵌队列：WS 未 OPEN 的控制帧先进队列，OPEN 后按序 flush（含 client_id 去重，防 WS 重连重放）
  - §7.2 `sync-orchestrator.ts` worker 内懒绑定：`userId===null ∧ guestBatchId===currentSessionBatchId` 时重绑定到 `getCurrentUser().id`，不改 synced 条目；批次不匹配跳过、无 batchId 僵尸警告
  - §7.3 `features/recording/lib/asr-timeout.ts` 纯状态机：12s 绝对超时 + partial 后 8s 尾包超时，降级时保持本地 capture 不动（forceCommand=true 不丢），UI 复位；迟到的 asr.done 只写 captureStore、不碰 UI
  - §7.4 `shared/lib/auth.ts` 新增 `auth:user-changed` CustomEvent（严格仅 login / logout 触发，silent refresh 不触发）+ `shared/lib/account-view-filter.ts` 按账号严格隔离本地条目可见性，timeline/chat 对此事件实时响应
- **回归测试**（新增）：
  - `features/chat/lib/pending-frames.test.ts` + `gateway-client-pending.test.ts`（13 + 6）
  - `shared/lib/sync-orchestrator.test.ts` 新 describe `lazy bind §7.2`（6）
  - `features/recording/lib/asr-timeout.test.ts`（18）
  - `shared/lib/auth-user-changed.test.ts`（6）
  - `shared/lib/account-view-filter.test.ts`（7）
  - 共 56 新单测，全部 regression: fix-cold-resume-silent-loss
- **教训**：
  - "基础设施已建好 + 用户还在丢数据" ≠ "再改基础设施"。运行时链路的每个分叉都要过"如果这步 5 秒内没回应，用户能不能挽回？"。一个没 timeout 的 send/await 就够用户丢一次输入。
  - 跨账号视图隔离必须在**单一读取入口**做（filterCapturesByAccountView），不能把它放进 mergeTimeline 也不能让每个调用者自行实现——否则下一次加第三个入口时漏一处就是 P0。
  - `auth:user-changed` 事件的语义必须**守住 silent refresh 不触发**这个边界——否则 sync-orchestrator 会在每次 token 刷新时扫全库，性能/数据归属都出问题。
- **已提炼**：❌ 待 Phase 3 审查后综合

### 2026-04-18 [bug] 冷唤醒首次录音/文字发送静默丢失（Phase 1-2 基础设施）
- **现象**：用户长时间未用打开 App 后首次录音 → 无处理提示、无新日记、录音完全丢失；首次打字发送 → 输入框清空但消息从未到达后端。
- **根因**（两层）：
  - 表层：`gateway-client.ts` `send()`/`sendBinary()` 在无 access_token 时 `console.warn + return` 静默吞消息；`chat-view.tsx:175` 在 send 后同步 `setInput("")`；无 `visibilitychange`/`App.resume` 守卫；`reconnectAttempts` 长时间后台后耗尽
  - 根层：**整个捕获链路强依赖网络/鉴权**，违反"混沌输入 + 本地优先"产品原则。userID 本应是同步路由键，却成了捕获前置。
- **修复方向**（spec-level）：本地优先捕获 — IndexedDB `captures` 表即时落地，同步调度器后台推送，userID 仅作同步键
- **本轮 Phase 1-2 基础设施**：
  - `shared/lib/capture-store.ts` — 跨 store 单事务 + 启动 GC + `CaptureNotFoundError`
  - `shared/lib/sync-orchestrator.ts` — 全局 worker + 200ms debounce + per-localId dedupe + 401 按 subject 隔离 + 30s 超时 + pending-scan 续触发
  - `features/chat/lib/gateway-client.ts` — `resetReconnectBackoff()`
- **待后续 PR**：Phase 3 gateway `client_id` 幂等；Phase 4 FAB 接入；Phase 5 ChatView 接入；Phase 6 时间线三角合并；Phase 7 UI 状态条；Phase 8 未登录归属
- **回归测试**：
  - `shared/lib/capture-store.test.ts`（regression: fix-cold-resume-silent-loss，含 C1/M4/M6/T5）
  - `shared/lib/sync-orchestrator.test.ts`（regression: fix-cold-resume-silent-loss，含 C2/C3/C4/M1/M2/M3）
  - `e2e/fix-cold-resume-silent-loss.spec.ts` — 9 个验收行为（暂未跑，等 Phase 4-5 FE 接入后执行）
- **教训**：
  - 用户反馈"静默丢失"时，**不要**首先考虑"加更好的错误提示"。要问：这个动作为什么需要网络才能成功？不需要就别等。
  - 对抗性审查对高风险基础设施有 4 Critical + 6 Major 的放大效应 — 并发/TOCTOU/tick 窗口这类问题不容易从正向实现看出
- **已提炼**：❌ 待后续 Phase 5/6 合并后综合提炼

### 2026-04-18 [流程改进] Spec 第一版诊断错误方向，用户点醒后整体重写
- **现象**：第一版 spec 把症状归因为"WS 断/token 过期/send 静默吞"，设计了"主动重连+抛异常+错误文案"路径。用户一句"为什么捕获要依赖网络？"直接否决整体方向。
- **根因**：Agent 在 Phase 1 偏重"复用现有机制"（gateway-client + session refresh），没回到产品原则（混沌输入 + 本地优先）去质疑"这条路径本该不存在"。
- **改进**：Phase 1 spec 撰写前，Agent 应先自问："这个路径上的每个外部依赖（网络/鉴权/服务）是必需的吗？若去掉它，能否仍满足用户需求？" 把这个提问作为 spec 概述的固定一节（"必需依赖 vs 可选依赖"清单）。
- **已提炼**：❌（下次若再出现类似"基础设施层的 fix 越做越偏"，再提炼为 CLAUDE.md 条目）

### 2026-04-16 [bug] 晚间总结路径分裂 + 明日预览包含已完成待办
- **现象**：晚间总结的"明天要做的事"中出现今天已完成的待办
- **根因**：`SmartDailyReport`(命令面板)走 legacy `report.ts`，将全量 pending 待办标记为 `todayPending` 喂给 AI，无显式 `tomorrowScheduled` 数据。v2 路径 `daily-loop.ts` 是正确的但未被命令面板调用
- **修复**：(1) `report.ts` evening 分支代理到 `generateEveningSummary`(v2)；(2) route 层补 `mode` 字段确保前端布局正确；(3) 删除死代码 `evening.md`/`morning.md`/`perspectives.md` + `EVENING_PROMPT`
- **回归测试**：无新增（gateway 测试环境缺依赖无法运行）
- **教训**：同一功能多条路径是高危模式 — handler 层统一入口，禁止路由层分叉到不同 handler
- **已提炼**：❌ 仅此例

### 2026-04-16 [bug] 随时时段创建待办被自动赋予 09:00 时间
- **现象**：在时间视图「随时」区域点 "+" 创建待办，提交后待办出现在「上午」时段而非「随时」
- **根因**：`todo-create-sheet.tsx` handleSubmit 中 `time || "09:00"` 将空时间回退为 09:00，导致 `assignTimeSlot` 把它归入 morning；编辑页 `todo-edit-sheet.tsx` 有同样的 09:00 回退 + 00:00 哨兵未识别问题
- **修复**：(1) 空时间用 `"00:00"` 哨兵替代 `"09:00"`，保留 scheduled_start 日期用于 filterByDate；(2) `assignTimeSlot` 中精确午夜 (hour=0, minutes=0) → "anytime"；(3) 编辑页 syncFromTodo 识别 00:00 为空时间、handleSave 同步用 00:00 哨兵
- **回归测试**：`features/todos/lib/time-slots.test.ts` — regression: fix-todo-anytime-time（4 个用例）
- **教训**：创建和编辑两条路径必须同步修复，审查时需检查 create/edit 对称性
- **已提炼**：❌ 仅此例

### 2026-04-13 [bug] goal_sync 目标重复生成 + 缺少层级组织
- **现象**：侧边栏和待办项目页中目标杂乱——重复的 goal（"学英语"+"英语学习"）、全部 L3 顶层平铺
- **根因**：(1) AI 编译时无已有 goal 列表上下文，无法去重；(2) allPageIndex 无 page_type，AI 不能区分 topic/goal；(3) goal page 硬编码 level=3 parent_id=NULL
- **修复**：prompt 注入 existingGoals + page_type 列 + 去重指令；DB 兜底 LOWER(TRIM(text)) 去重；goal page 按 parent_page_id 挂载（level=parent.level-1）；parent_page_id UUID 校验
- **回归测试**：`wiki-compiler.test.ts` 6 个 + `wiki-compile-prompt.test.ts` 6 个
- **教训**：AI 输出去重需双层防护——prompt 引导语义去重 + DB 层精确匹配兜底（加 LOWER+TRIM 归一化）
- **已提炼**：❌ 仅此例

### 2026-04-13 [bug] Layer 3 domain 废弃残留 → page_title 即时归类
- **现象**：AI prompt 仍指导生成 domain 字段但结果被丢弃，浪费 token；record 归类依赖异步 wiki-compiler，无即时反馈
- **根因**：Phase 11 废弃 domain 时只注释了 process.ts 的写入逻辑，prompt 和接口未同步清理
- **修复**：prompt §3 domain → page_title（AI 从已有 page 列表语义匹配）；process.ts 即时归类（精确匹配→link / 未匹配→create+link）；lightweight-classifier 跳过已归类 record
- **回归测试**：`process-classify.test.ts` — 9 个测试；`lightweight-classifier.test.ts` 更新跳过逻辑断言
- **教训**：废弃字段必须全链路清理（prompt→接口→解析→log），否则残留会持续浪费资源；token_count 增量操作跨模块时需防重复计数
- **已提炼**：❌ 仅此例

### 2026-04-13 [重构] Repo 层事务支持 — 消除 raw SQL 绕过 repo 的技术债
- **现象**：wiki-compiler executeInstructions 中 33 处 raw SQL 绕过 repo 层，知识图谱显示 8 个关键模块完全断裂
- **根因**：pool.ts 的 query/execute 不支持传入 pg.PoolClient，repo 方法无法在事务中使用
- **修复**：pool.ts 加可选 client 参数 → 5 个 repo 透传 → wiki-compiler 30 处 raw SQL 替换为 repo 调用 → manage-wiki-page + wiki.ts goal 创建提取共享函数
- **回归测试**：`gateway/src/db/pool.test.ts` — 19 个测试
- **教训**：事务内操作应通过 repo 层 + 可选 client 参数，而非直接 raw SQL。新增 repo 方法时应预留 client 参数
- **已提炼**：❌ 可考虑写入 CLAUDE.md 已知陷阱

### 2026-04-12 [bug] 录音按钮无法中断系统音频播放
- **现象**：用户按住录音按钮时，后台音乐不会暂停
- **根因**：(1) Pre-capture 阶段（120ms 后）打开麦克风但不请求音频焦点，音频焦点在 startRecording（长按确认后）才请求，存在时间窗口；(2) Android 使用 AUDIOFOCUS_GAIN_TRANSIENT，部分播放器只降低音量不暂停；(3) Android WebView getUserMedia 不会自动请求音频焦点（Chromium 已知行为）
- **修复**：startPreCapture 中在 getUserMedia 前调用 activateAudioSession()；stopPreCapture 和 catch 中添加 deactivateAudioSession()；Android 插件改用 AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE
- **回归测试**：无（涉及原生平台音频硬件，无法自动化测试）
- **教训**：WebView 中 getUserMedia 不管音频焦点，必须用原生插件显式控制；录音场景用 EXCLUSIVE 而非 TRANSIENT
- **已提炼**：❌ 仅此例，原生平台特定问题

### [2026-04-12] [流程改进] 全面清除 deviceId 概念
- **现象**：deviceId 是早期无用户系统时的设备标识，遗留在 JWT、Session、WS 消息、Handler、前端 API 等 250+ 处引用
- **根因**：Migration 044 已将身份主键从 device_id 迁移到 user_id，但代码层未同步清理
- **修复**：JWT 移除 deviceId；Session key 改 userId；WS 消息全部移除 deviceId；前端 device.ts 改为 no-op；auth 路由 deviceId 改为可选；diary/manager 参数统一用 userId
- **回归测试**：`shared/lib/__tests__/device.test.ts`、`gateway/src/diary/manager.test.ts`
- **教训**：身份系统迁移时应一次性清理所有层（JWT → Session → WS → Handler → Frontend），不要只改 DB 层留下代码残留
- **已提炼**：❌ 此例特殊，无通用性

### [2026-04-12] [bug] 删除日记卡片报错 relation "strike" does not exist
- **现象**：用户删除日记时弹出「删除失败：relation "strike" does not exist」
- **根因**：migration 064 已删除 strike 表，但 `gateway/src/db/repositories/record.ts` 的 `deleteByIds()` 仍执行 `DELETE FROM strike WHERE source_id IN (...)`
- **修复**：全面清理 13 个文件中的 strike/bond 表引用。CRITICAL SQL（11处）全部改为 no-op 或迁移到 wiki_page。WARNING 字段（4处）删除 strike_id。LOW 测试 mock（5处）清理。
- **回归测试**：424 个单元测试全部通过
- **教训**：删除数据库表（DROP TABLE migration）后，必须全局搜索 `FROM/INTO/UPDATE/JOIN/DELETE FROM <table>` 并清理所有引用。仅清理触发报错的代码不够，非高频调用路径的残留 SQL 会在后续运行时爆炸。
- **已提炼**：✅ 写入 CLAUDE.md 已知陷阱

### [2026-04-12] [流程改进] UI/UX 审查 Round 1 移动端精修

- **现象**：移动端存在多项 WCAG/HIG 不达标问题（对比度、触控目标、ARIA 语义），首屏加载 51 个组件无懒加载，FAB 与弹窗层级冲突
- **根因**：UI 组件逐步累积未经系统性审查，shadcn/ui 基础组件合规但业务组件未跟进
- **修复**：
  - 对比度: --muted-foreground 52%→58%, --card 11%→13%
  - 触控: Header 按钮 min 44px, gap-1→gap-2, Tab min-h 48px
  - ARIA: tablist/tab 角色 + aria-selected + 关闭按钮 aria-label
  - 性能: 14 个 overlay 改为 dynamic import, 简报骨架屏(300ms 延迟防闪)
  - 视觉: 日记卡片 source_type 左边框, 待办时段指示条, 头像渐变 token 化
  - 层级: FAB 在任意弹窗/侧边栏打开时隐藏
- **回归测试**: `features/workspace/components/ui-ux-audit-r1.test.ts` — 26 个单元测试
- **教训**:
  - Tailwind transition 类冲突: 同一元素不能有 `transition-all` 和 `transition-[specific]`，后者会覆盖前者。应统一为一个 transition 声明覆盖所有属性。
  - FAB visible 逻辑需覆盖所有浮层（overlay + sidebar + suggestions），遗漏任何一个都会导致视觉遮挡
- **已提炼**: ❌ Tailwind transition 冲突为首次遇到，暂不提炼

### [2026-04-12] [bug] 早晚报待办过时 + 数据范围修正

- **现象**：早报展示大量与今天无关的古早待办（两周前创建无排期的），用户看到积压而非"今天要做什么"。晚报缺少日记亮点提取。
- **根因**：早报 `prioritizedTodos` 在今日排期和逾期之外，还用全量 pending 待办填充（`pendingTodos.filter(...)` fallback），导致古早待办占满列表。逾期判断用时间戳级比较，多日任务被错误标记为逾期。晚报 user message 只传日记 transcript 原文和条数，AI 无法提取结构化亮点。
- **修复**：(1) 早报移除全量 pending fallback，只展示 todayScheduled + overdue；(2) overdue 改为日期级比较，增加 `endDate >= today` 排除多日任务；(3) 晚报增加 diaryEntrySummaries（每条 HH:mm + 前100字），insight prompt 改为"今日亮点"引导
- **回归测试**：`gateway/src/handlers/daily-loop.test.ts` — 标注 `regression: fix-briefing-stale-todos`（11 个测试用例）
- **教训**：传给 AI 的数据范围应精确匹配报告意图，全量数据 + "让 AI 自己挑" ≠ 精确过滤 + "AI 只处理相关的"
- **已提炼**：❌ 仅此例

### [2026-04-11] [bug] Wiki 编译管线多层 AI 幻觉导致 FK 违约

- **现象**：Wiki compile API 反复返回 500，每次修一个又冒出新的 FK violation。先后出现 6 种不同的失败模式，编译无法完成
- **根因**：AI（LLM）在编译指令中幻觉出不存在的 UUID，数据库执行时 FK 约束报错。具体 6 层问题：
  1. **UUID 格式非法**：AI 输出 `2aeebae7-4bfa-4bfa-4bfa-4bfa-4bfa-4bfa-4bfa`，不符合 UUID v4 格式
  2. **record_id 不存在**：`wiki_page_record` INSERT 引用了 AI 编造的 record ID
  3. **wiki_page_id 不存在（update_pages）**：AI 指令更新已被删除的 cluster 迁移空壳页面
  4. **wiki_page_id 不存在（split_page）**：AI 尝试拆分不存在的页面
  5. **wiki_page_id 不存在（merge_pages）**：AI 尝试合并不存在的页面
  6. **wiki_page_id 不存在（goal_sync）**：AI 在 goal_sync.create 中编造 wiki_page_id，todo INSERT 触发 FK
- **修复**：逐层添加防御性校验（wiki-compiler.ts）：
  1. `isValidUuid()` 正则校验所有 AI 输出的 UUID
  2. `wiki_page_record` INSERT 改为 `SELECT ... WHERE EXISTS (SELECT 1 FROM record WHERE id = $2)`
  3. `update_pages` 前 `SELECT 1 FROM wiki_page WHERE id = $1` 存在性检查
  4. `split_page` 前同样存在性检查
  5. `merge_pages` 前同样存在性检查
  6. `goal_sync` 的 `wiki_page_id` 先验证页面存在，不存在则置 null
- **回归测试**：`gateway/src/cognitive/wiki-compiler.test.ts`（已有 mock 测试覆盖主流程）
- **教训**：**LLM 输出的任何 ID（UUID/FK 引用）都不可信**。在执行 DB 写入前，必须对每个 AI 产出的 ID 做：(1) 格式校验（正则）；(2) EXISTS 存在性查询。不能假设 AI 只会引用 prompt 中给出的 ID——它会编造格式正确但不存在的 UUID，也会编造格式都不对的伪 UUID
- **已提炼**：✅ 已写入 CLAUDE.md（[AI 幻觉] 规则）

### [2026-04-11] [bug] Wiki 编译连接被 Supabase Pooler 杀死

- **现象**：编译第 1 批（30 条）成功后，第 2 批启动时报 `Connection terminated unexpectedly`，gateway 崩溃
- **根因**：`pg_try_advisory_xact_lock` 包裹在 `BEGIN...ROLLBACK` 事务中，但编译 AI 调用耗时 90-110 秒。Supabase Transaction Pooler（端口 6543）默认连接超时约 60 秒，长时间持有事务的连接被强制终止
- **修复**：将 `pg_try_advisory_xact_lock` 替换为进程内 `Set<string>` 内存锁。`compileLocks.add(lockKey)` 获取锁，`finally { compileLocks.delete(lockKey) }` 释放。单进程部署无需分布式锁
- **附带修复**：
  - `server.requestTimeout` 从 Node.js 默认 300s 延长到 600s
  - `server.headersTimeout` 和 `server.keepAliveTimeout` 同步延长
- **回归测试**：无（需真实数据库+长时间运行环境）
- **教训**：Supabase Transaction Pooler 不适合持有长事务（>60s）。advisory lock 包在事务中，事务被 pooler 杀死后锁丢失但编译也中断。对于单实例服务，内存锁比 DB 锁更可靠
- **已提炼**：✅ 已写入 CLAUDE.md（[数据库锁] 长事务规则）

### [2026-04-13] [bug] deviceId 残留导致录音失败+登录闪退+路由401

- **现象**：(1) 松开录音总是提示"录音已保存，待网络恢复后重试"但上滑正常 (2) 登录后立即退回登录界面 (3) 部分 API 返回 401
- **根因**：`fix-remove-device-id`（3c39ed9）清理了 JWT/WS/Session 层的 deviceId，但遗漏了三个层面：
  1. **数据库 schema**：`record.device_id` 仍是 NOT NULL，新代码不传 deviceId → INSERT 失败 → `asr.done` 无法发出 → 前端 15 秒超时
  2. **gateway 未重新编译**：`pnpm build` 有 TS 错误未修复，服务器运行的是旧编译产物，旧代码要求 login 必传 deviceId
  3. **路由层 `getDeviceId(req)`**：50+ 处调用，JWT 无 deviceId 时抛 401
- **修复**：
  1. 迁移 066：`ALTER TABLE record ALTER COLUMN device_id DROP NOT NULL`
  2. 修复 4 个 TS 编译错误，重新 build + 部署
  3. `getDeviceId` fallback 到 userId（临时），然后全面清理 18 个路由文件改用 `getUserId`
- **回归测试**：60 个（`device-id-cleanup.test.ts`），验证所有路由文件不再 import/调用 getDeviceId
- **教训**：身份体系迁移（deviceId→userId）必须一次性覆盖 JWT→WS→Session→HTTP路由→DB Schema→编译部署 全链路。遗漏任一层都会在不同时机爆炸：Schema NOT NULL → 录音失败；路由层 getDeviceId → API 401；未编译 → 旧代码阻止登录
- **已提炼**：✅

### [2026-04-11] [bug] Node.js HTTP 服务器默认超时截断编译响应

- **现象**：Wiki compile API 在约 300 秒时被截断，返回空响应（非 500），gateway 日志无错误
- **根因**：Node.js `http.Server` 默认 `requestTimeout = 300000`（5 分钟），多批次编译总耗时超过 5 分钟时，服务器主动关闭连接
- **修复**：在 `gateway/src/index.ts` 中设置：`server.requestTimeout = 10 * 60 * 1000`（10 分钟），`headersTimeout` 和 `keepAliveTimeout` 同步延长
- **回归测试**：无（需长时间运行环境）
- **教训**：Node.js HTTP 服务器有 3 个独立的超时配置（requestTimeout / headersTimeout / keepAliveTimeout），任何一个都可能静默截断长请求。需要所有三个都设置
- **已提炼**：❌ 仅此例

### [2026-04-11] [流程改进] Phase 12-13 Strike 引擎停用 + 代码清理

- **现象**：Wiki 编译管线验证通过后，执行 Phase 12（停用 Strike 引擎）和 Phase 13（前端展示迁移 + 代码清理）
- **变更清单**：
  - **daily-cycle.ts**：移除 `runBatchAnalyze`、`runEmergence`、`maintenance` 三步调用，替换为 `compileWikiForUser()` 单步
  - **report.ts**：数据源从 strike/bond/cluster 全面切换到 wiki page + record
  - **cognitive-stats.ts**：stats 改查 wiki page 数据；`/cognitive/compile` 替代 `/cognitive/batch-analyze`
  - **strikes.ts / cognitive-clusters.ts**：路由返回空/410，标记 @deprecated
  - **goals.ts**：移除 `debug-emergence`、`emergence`、`backfill` 路由
  - **前端删除**：`strike-preview.tsx`、`use-strikes.ts`、`life-map.tsx`、`cluster-detail.tsx`、`use-cognitive-map.ts`、`stats-dashboard.tsx`
  - **note-card.tsx**：移除 StrikesSection 渲染
  - **todo-workspace-view.tsx**：`cluster_id` 引用改为 `wiki_page_id`
  - **domain-config.ts**：标记 @deprecated
- **测试结果**：前端 328/328 通过；Gateway 625/625 通过（10 个预存在失败，无新增）
- **教训**：大规模引擎替换应分两步：先验证新引擎（Phase 11 Wiki 编译），再停用旧引擎（Phase 12-13）。避免同时切换导致无法定位问题
- **已提炼**：❌ 流程经验，无代码规则

### [2026-04-11] [bug] 早晚报绕过 v2 prompt 架构 + 时区 bug
- **现象**：(1) 早晚报 Soul 截断到 200 字，不加载 UserAgent/Memory/Wiki/Goals (2) `toDateString` 用 `toISOString()` 返回 UTC 日期，北京 0:00-8:00 间日期筛选错一天 (3) 早报缺目标进度，晚报缺日记洞察
- **根因**：daily-loop.ts 在 v2 架构重构后仍走老管线（内联 prompt + 散装 loadSoul/loadProfile），且 `toDateString` 违反时区契约
- **修复**：(1) 接入 `loadWarmContext(mode:"briefing")` + `buildSystemPrompt(agent:"briefing")`，Soul 完整注入 (2) `toDateString` 重命名为 `toLocalDateStr`，内部用 `toLocalDate()` 返回本地日期 (3) 早报新增 `goal_pulse`、晚报新增 `insight`/`affirmation` (4) 路由层 null 返回改为 `{disabled:true}` (5) `loadWarmContext` 加 try/catch 降级 (6) report.ts 同步修复
- **回归测试**：`gateway/src/handlers/daily-loop.test.ts` — 40 个测试；`e2e/briefing-v2.spec.ts` — 3 个 E2E 测试
- **教训**：新建 handler 或重构架构后，必须检查所有消费方是否同步接入新架构（daily-loop/report 被遗漏）；`toISOString()` 在日期比较中永远不安全
- **已提炼**：✅ CLAUDE.md 已有时区契约覆盖

### [2026-04-11] [bug] 图片插入后显示文字描述而非缩略图
- **现象**：用户插入图片后，时间线卡片显示 "[图片内容无法识别]" 文字而非图片缩略图
- **根因**：(1) ingest.ts 图片 record 的 source 设为 "manual" 而非 "image"，isImage 检测不可靠 (2) Vision AI 失败时 title/short_summary 存储无用 fallback 文字 (3) 缩略图在 DOM 中排在文字之后，不够醒目
- **修复**：后端 source 改为 "image"、Vision 失败时 title="图片" + short_summary=""；前端缩略图 DOM 顺序提前、图片无 short_summary 时不显示文字、img onError 使用 React state 管理
- **回归测试**：`features/notes/components/notes-timeline.test.tsx` + `gateway/src/routes/ingest.test.ts` — 标注 `regression: fix-image-thumbnail`
- **教训**：ingest 路由创建 record 时 source 字段应匹配实际来源类型，避免前端做 fallback 检测
- **已提炼**：❌ 仅此例，无通用性

### [2026-04-11] [bug] 待办项目视图添加后消失
- **现象**：在项目视图中添加待办后，待办立即消失。项目卡片始终显示 0 个任务。无论从项目详情页还是视图页直接添加都复现
- **根因**：`gateway/src/db/repositories/todo.ts` 的 `findByUser`/`findByDevice` SQL 查询包含 `AND t.parent_id IS NULL`，意图排除子任务，但同时排除了挂在项目/目标（level>=1）下的行动任务（level=0）。这些任务有 `parent_id` 指向项目，被错误过滤
- **修复**：将 `AND t.parent_id IS NULL` 改为 `AND (t.parent_id IS NULL OR p.id IS NOT NULL)`。利用已有的 `LEFT JOIN todo p ON p.id = t.parent_id AND p.level >= 1`：parent 是项目/目标时 `p.id IS NOT NULL`（返回），parent 是普通任务时 `p.id IS NULL`（排除子任务）
- **回归测试**：`gateway/src/db/repositories/todo.test.ts` — 标注 `regression: fix-todo-project-vanish`（4 个用例）
- **教训**：SQL WHERE 条件中用 `parent_id IS NULL` 排除子表记录时，如果 parent_id 有多种语义（指向不同 level 的实体），必须区分处理，不能一刀切
- **已提炼**：❌ 仅此例

### [2026-04-10] [bug] Wiki 编译 advisory lock 泄漏导致 compile 永久失效
- **现象**：wiki compile API 间歇性返回 `records_compiled: 0`，E2E 行为5 flaky（第一次 9.4 分钟超时失败，retry 才通过）。行为1/2 耗时从预期 1-2 分钟膨胀到 7-8 分钟
- **根因**：`wiki-compiler.ts` 使用 `pg_try_advisory_lock(hashtext(key))`（session-level lock）防止并发编译。但 Supabase 使用 transaction pooler（端口 6543），lock 和 unlock 被路由到不同的后端连接。unlock 在后端 B 执行，但锁实际在后端 A 上，导致锁永远不释放。后续所有 compile 调用 `pg_try_advisory_lock` 返回 false → 立即返回空结果
- **诊断过程**：
  1. 从 DB 查 record 状态 → 所有 record 都已 digested、compile_status 正确，排除 digest 问题
  2. 诊断脚本复现单 record 流程 → digest 5s + compile 37s = 正常
  3. 直接查 `pg_try_advisory_lock` → 返回 false → **锁被另一个 session 持有，无法释放**
- **修复**：
  1. 将 `pg_try_advisory_lock` 改为 `pg_try_advisory_xact_lock`（事务级锁）
  2. 锁操作包裹在 `BEGIN...ROLLBACK` 事务中，事务结束时锁自动释放
  3. 移除手动 `pg_advisory_unlock` 调用（不再需要）
- **附带修复**：
  - `findPendingCompile` 增加 `AND archived = false`，已删除日记不再参与编译
  - `compileWikiForUser` 改为循环处理所有 pending record（最多 5 轮 × 30 条），避免积压
  - compile 首轮无 pending 时等待 undigested record 完成（最多 90s）
  - compile AI 调用 tier 从 `report`(thinking:ON) 改为 `agent`(thinking:OFF)
- **回归测试**：`e2e/cognitive-wiki.spec.ts` 行为5 — 含 compile + page 关联检查 + AI fallback
- **教训**：PostgreSQL session-level advisory lock（`pg_advisory_lock/unlock`）在连接池的 transaction mode 下不可靠，lock 和 unlock 可能路由到不同后端。必须使用 `pg_advisory_xact_lock`（事务级，自动释放）或用行级锁替代
- **已提炼**：✅ 已写入 CLAUDE.md（[数据库锁] 规则）

### [2026-04-10] [bug] 日记删除后幽灵 Strike 残留
- **现象**：删除日记后，关联的 Strike 仍然存在（source_id=NULL），批处理后"幽灵"认知数据出现
- **根因**：migration 030 设置 strike FK 为 `ON DELETE SET NULL`，删除 record 后 strike 变成孤儿但仍为 active 状态。batch-analyze 的 `findActive()`/`getNewStrikes()` 不过滤 `source_id IS NULL`
- **修复**：
  1. `record.deleteByIds()` 先 `DELETE FROM strike WHERE source_id IN (...)` 再删 record
  2. 新增 migration 057 清理存量孤儿 strike（`source_id IS NULL AND is_cluster = false`）
- **回归测试**：无（需真实数据库环境，bond/strike_tag 的 ON DELETE CASCADE 由 DB 保证）
- **教训**：删除有 FK 子表的主表数据时，必须确认 FK 行为（CASCADE vs SET NULL）。SET NULL 会留下孤儿数据被后续管线处理
- **已提炼**：❌ 仅此例

### [2026-04-10] [bug] 登录时 ai_diary 唯一约束冲突
- **现象**：登录时报错 `duplicate key value violates unique constraint "idx_ai_diary_user_notebook_date_unique"`
- **根因**：`link-device.ts` 的 `linkDeviceToUser()` 对 `ai_diary` 表执行 `UPDATE SET user_id = $1 WHERE device_id = $2 AND user_id IS NULL`，但如果用户已有同一 `(user_id, notebook, entry_date)` 的条目（从另一设备），就违反唯一约束。`soul`/`user_profile` 表已有冲突处理，但 `ai_diary` 遗漏了
- **修复**：三步处理——先将冲突条目内容合并到已有 user 条目，再删除孤儿条目，最后无冲突条目正常绑定 user_id
- **回归测试**：无（需真实数据库环境）
- **教训**：对有唯一约束的表做批量 `UPDATE SET user_id` 时，必须先检查/处理冲突，不能盲目更新
- **已提炼**：❌ 仅此例

### [2026-04-09] [bug] 待办时间编辑后日期/时间偏移
- **现象**：待办创建为早上 9:00，编辑为下午 3:00 后，被移动到昨天下午 7 点。北京时间 0:00-8:00 的待办编辑后日期会错位到前一天
- **根因**：前端 5 处 `new Date(ts.replace(/Z$/i, ""))` 将 UTC ISO 时间戳的 Z 后缀剥离，导致浏览器将 UTC 时间当作本地时间解析，产生 -8 小时偏移。同时 `todo-workspace-view.tsx` 日期分组使用 `toISOString().split("T")[0]` 获取 UTC 日期而非本地日期
- **修复**：
  1. `date-utils.ts` `parseScheduledTime()` 移除 `.replace(/Z$/i, "")`，直接 `new Date(ts)`
  2. `todo-edit-sheet.tsx`、`todo-detail-sheet.tsx` 改用 `parseScheduledTime()`
  3. `use-todo-store.ts` `postponeTodo()` 改用 `parseScheduledTime()` + `localTzOffset()` 构造带偏移时间
  4. `todo-workspace-view.tsx` 时间显示移除 Z-strip；日期分组改用 `getLocalToday()`/`toLocalDateStr()`/`toLocalDate()`
  5. `todo-detail-sheet.tsx` `handleSave` useCallback 依赖数组补充 `priority`
- **回归测试**：`features/todos/lib/date-utils.test.ts` — 标注 `regression: fix-todo-time-shift`（6 个用例）
- **教训**：前端解析后端返回的 `timestamptz` 值时，禁止剥离 Z 后缀。`new Date(isoString)` 会正确解析 UTC 并通过 `getHours()`/`getDate()` 返回本地时间。`toISOString().split("T")[0]` 获取的是 UTC 日期，在 UTC+8 的 0:00-8:00 会错位
- **已提炼**：✅ 已写入 CLAUDE.md（前端时区 2 条规则）

### [2026-04-09] [bug] AI 工具调用结果丢失 + 系统性时区残留
- **现象**：(1) AI 搜索"今天的日记有几条"总是回答 0 条，即使后端查到了 4 条记录；(2) 搜索到 4 条今天的记录，AI 误判其中 1 条为昨天（因 UTC 日期 `04-08T17:23Z` 被直接展示）；(3) 多处 `new Date()` + `fmt()` 在 UTC 服务器上返回错误日期
- **根因**：三层问题叠加——
  1. **传输层**：`provider.ts` 手动工具循环中，Step 1 的 tool-result 消息不符合 AI SDK v6 的 `ModelMessage` schema（`output` 字段格式错误），导致 `InvalidPromptError`，模型收不到工具结果
  2. **决策层**：模型看到上下文中之前的"0 条"历史回答，直接复读而不调工具
  3. **显示层**：搜索结果的 `created_at` 直接暴露 UTC 时间（如 `2026-04-08T17:23:03Z`），AI 按 UTC 日期判断，误将北京时间 4/9 凌晨的记录归为 4/8
  4. **计算层**：`search.ts` 的 `resolveDate()`、`date-anchor.ts` 的 `fmt()/buildDateAnchor()` 等 10+ 个文件仍用 `new Date()`（服务器本地时间）而非 `tz.ts`（Asia/Shanghai）
- **修复**：
  1. **AI SDK v6 消息格式**：重写 `provider.ts` `streamWithTools` 的工具结果构造，`output` 使用 `{ type: "text", value: JSON.stringify(result) }` 符合 SDK discriminated union schema；移除已废弃的 `maxSteps: 1`（v6 用 `stopWhen` 替代，默认 `stepCountIs(1)`）；添加 Step 1 验证失败的 fallback（将工具结果作为文本消息重发）
  2. **强制工具调用**：`agents/chat.md` 增加"数据查询必须用工具"规则；`chat.ts` 增加 `isDataQuery()` 模式检测，匹配时注入系统提示强制模型调工具
  3. **UTC→本地时间显示**：新增 `tz.ts` `toLocalDateTime()` 函数（返回 `YYYY-MM-DD HH:mm` 北京时间）；`search.ts`、`view.ts`、`chat.ts`、`report.ts` 所有返回给 AI 的 `created_at`/`scheduled_start`/`generated_at` 统一用 `toLocalDateTime()` 转换
  4. **系统性时区修复**：`date-anchor.ts` `fmt()` 内部改用 `TZDate(Asia/Shanghai)` 解释任意 Date；`buildDateAnchor()`/`formatDateWithRelative()` 默认用 `tzNow()`；`search.ts` `resolveDate()` 改用 `tzToday()/daysAgo()/daysLater()`；`daily-loop.ts`/`report.ts`/`proactive/engine.ts`/`chat.ts`/`action-panel.ts`/`daily-cycle.ts` 的 `new Date()` 全部替换为 `tzNow()`
- **回归测试**：`gateway/src/handlers/daily-loop.test.ts` — 标注 `regression: fix-morning-briefing`（更新了 dayRange 期望值）；`gateway/src/lib/tz.test.ts`（22 个用例）
- **教训**：
  1. AI SDK 大版本升级（v5→v6）会静默改变消息 schema（`output` discriminated union、`maxSteps` 移除），必须读源码确认格式
  2. 时区修复不能只修数据查询层，还要修显示层——UTC 时间直接给 AI 看，AI 会按字面日期判断
  3. 工具调用链有 4 个可能断裂的层：模型决策→参数传递→执行→结果回传，每层都需要独立的观测日志
- **已提炼**：❌ 待提炼（AI SDK 消息格式 + UTC 显示层两条规则有通用性）

### 2026-04-08 [bug] 日历滑动与Tab切换手势冲突
- **现象**：待办页时间视图中，在日历条上左右滑动切换周时，同时触发了 tab 切换
- **根因**：page.tsx 的全局 handleTouchEnd 有 swipeable-task-item 的 closest 豁免，但缺少 calendar-strip/calendar-expand 的豁免，事件冒泡导致两个 handler 同时触发
- **修复**：在 page.tsx handleTouchEnd 的 closest 检查中增加 calendar-strip 和 calendar-expand
- **回归测试**：E2E 覆盖（纯 DOM 事件逻辑无法在 vitest 中有效模拟）
- **教训**：新增组件级水平手势时，必须同步更新 page.tsx 的全局手势豁免列表和 app-mobile-views.md 的手势规则枚举
- **已提炼**：❌ 仅此例，待观察是否再次出现

### [2026-04-08] [流程改进] Phase 1b spec 审查不得后台化
- **现象**：主 Agent 将 spec 审查 agent 放到后台运行，同时直接进入代码修改，审查结果回来时实现已完成
- **根因**：主 Agent 为追求速度，错误地将 Phase 1b（spec 审查）与 Phase 2b（实现）并行执行
- **修复**：在 CLAUDE.md「已知陷阱」中新增规则：Phase 1b 必须前台等待，审查→修正→用户确认后才能进入实现
- **教训**：审查的价值在于拦截实现前的 spec 偏差，后台化等于跳过审查
- **已提炼**：✅ 已写入 CLAUDE.md

### [2026-04-08] [bug] 早报时区错位 + 问候语基于待办
- **现象**：(1) 7:30 推送早报返回昨天的缓存内容；(2) 晨间问候语干燥，围绕待办数量，≤15字限制过紧
- **根因**：(1) `daily-loop.ts` 使用 `toISOString().split("T")[0]` 获取 UTC 日期，7:30 AM 北京时间 = UTC 前一天 23:30，缓存 key 命中昨日数据；(2) prompt 以"根据待办数据"为主语，soul/profile 仅附加 hint
- **修复**：
  1. `daily-loop.ts`、`engine.ts`、`report.ts` 所有日期计算改用 `fmt()`（本地时间），yesterday/tomorrow 改用 `setDate` 模式
  2. 晨间 prompt 改为"根据用户画像"，soul/profile 用 XML 标签包裹作为 prompt 主体
  3. greeting 字数从 ≤15 放宽到 ≤30
  4. `templates.ts` 同步更新，`report.ts` 补充 soul/profile 占位符替换
- **回归测试**：`gateway/src/handlers/daily-loop.test.ts` — 标注 `regression: fix-morning-briefing`（8 个用例）
- **教训**：日期相关逻辑必须统一使用 `fmt()`（本地时间），禁止直接用 `toISOString().split("T")[0]`。同一个 prompt 模板有多个消费者时，更新模板必须同步更新所有消费者的占位符替换逻辑
- **已提炼**：✅ 已写入 CLAUDE.md（[日期] + [模板] 两条规则）

### [2026-04-08] [bug] AI 生成标签数超过 5 个限制 + strike_tag 弃用
- **现象**：record 的标签数经常超过 5 个（设计上限），截图显示单条记录 6+ 个标签
- **根因**：fix-tag-limit 只修了 API 层和前端，遗漏了 gateway 内部 3 条 AI 写入路径（process.ts/digest.ts/batch-analyze.ts）。多条 strike 各自产生 tags 累加写入同一 record，无总量控制
- **修复**：
  1. unified-process-prompt 加"最多5个"硬限
  2. process.ts `parsed.tags.slice(0, 5)` 截断
  3. digest 路径：strike_tag 弃用，移除 strikeTagRepo 调用和 prompt 中 strike tags 字段
  4. batch-analyze：移除 strikeTagRepo，传播加 `countByRecordId >= 5` 检查
  5. records.ts 手动创建路径加 `.slice(0, 5)`
- **回归测试**：无（纯后端 AI 逻辑，需集成测试验证）
- **教训**：限制类修复必须检查所有写入路径，不能只修 API 层。应列出所有 `addToRecord` / `createMany` 调用点逐一排查
- **已提炼**：❌ 仅此例，无通用性（等出现第二次再提炼）

### [2026-04-11] [bug] 录音处理通知状态滞后
- **现象**：录音完成后日记已在时间线可见，但 FAB 胶囊仍显示"处理中"5-30 秒，等 AI 后处理完成才消失
- **根因**：`fab.tsx` 在 `asr.done` 时设置 `processing=true` 显示"处理中"胶囊，要等 `process.result` 消息才清除。但日记在 `asr.done` 时已创建可见，用户感知与系统状态不匹配
- **修复**：`asr.done` 不再设 `processing=true`，改为 `fabNotify.success("已记录")` 短暂提示；`process.result` 静默刷新时间线不弹通知；`error` case 用 `pipelineIdRef` 判断是否显示错误；移除 30s safety timeout
- **回归测试**：`features/recording/components/fab-notify-stale.test.ts` — 标注 `regression: fix-recording-notify-stale`
- **教训**：异步管线的通知粒度应与用户感知对齐——用户关心的是"我的内容保存了吗"，而非"AI 后处理完了吗"
- **已提炼**：❌ 仅此例，无通用性

### [2026-04-12] [bug] 上滑指令 CommandSheet 堵塞无响应
- **现象**：用户上滑触发指令后，长时间无响应或 CommandSheet 永远卡在"处理中"
- **根因**：三层问题叠加：(1) Layer 2 双阶段串行 AI 调用（classifyVoiceIntent + matchTodoByHint/executeVoiceAction），总耗时 5-20 秒；(2) AI 返回空 actions 时 process.result 无 todo_commands，CommandSheet phase 永远停在 "processing"；(3) 上滑松手后到 CommandSheet 打开前无视觉反馈
- **修复**：(1) 新建 commandFullMode 单阶段模式，预加载待办+目标+文件夹上下文，单次 AI 调用替代双阶段串行，支持待办/日记/搜索/文件夹四类工具，预期 2-5 秒；(2) app/page.tsx process.result handler 兜底空结果和错误，CommandSheet 新增 empty/error phase + 20 秒超时保护；(3) 上滑松手后 fabNotify.info("指令处理中...")
- **回归测试**：`gateway/src/handlers/command-full-mode.test.ts`（13 个）+ `gateway/src/handlers/command-full-prompt.test.ts`（9 个）+ `features/todos/components/command-sheet.test.tsx`（8 个）— 标注 `regression: fix-command-sheet-stuck`
- **教训**：多阶段串行 AI 调用应尽量合并为单阶段含上下文的调用。上下文越完整，后处理越少，总耗时越低。
- **已提炼**：❌ 仅此例（等出现第二次再提炼）

### [2026-04-12] [bug] 提醒功能未生效 — Agent工具+编辑页+recalc
- **现象**：闹钟、日历、提前通知等提醒功能实际均未生效，AI Agent 工具也无法设置提醒
- **根因**：三个集成断点：(1) Agent 工具 create_todo/update_todo 的 schema 缺少 reminder_before、reminder_types 参数，AI 无法设置提醒；(2) update_todo handler 修改 scheduled_start 后未触发 recalcReminderAt，已有提醒时间不同步；(3) todo-edit-sheet 完全没有提醒设置 UI
- **修复**：(1) create_todo/update_todo schema 添加 reminder_before + reminder_types，handler 添加 reminder_at 计算和 recalc 逻辑（含 scheduled_start=null 时清除 reminder_at）；(2) todo-edit-sheet 添加提醒选项（不提醒/5分/15分/30分/1小时前），清除 date 时自动重置 reminderBefore；(3) 对抗审查发现的3个边界问题均已修复
- **回归测试**：`gateway/src/tools/definitions/create-todo.test.ts`（5个）+ `gateway/src/tools/definitions/update-todo.test.ts`（6个）+ `features/todos/components/todo-edit-sheet.test.tsx`（5个）— 标注 `regression: fix-reminder-not-working`
- **教训**：Agent 工具 schema 必须与 REST API 参数保持同步。当 REST 路由支持某个参数但工具不支持时，AI 等于缺了一只手。新增 DB 字段时应同时检查所有写入路径（REST + 工具 + 前端）
- **已提炼**：❌ 首次出现

### [2026-04-13] [bug] domain 字段全面废弃 — 双重分类体系清理
- **现象**：侧边栏杂乱，wiki page 和 domain 双体系并存，AI prompt 同时收到 domain 和 page title 造成分类混乱
- **根因**：domain 字段是旧分类体系残留。fix-sidebar-wiki-mgmt 废弃了 domain 工具但未清理 domain 字段的读写路径（6处写入+12处读取+2个废弃函数）。wiki-compiler prompt 同时传 existingDomains 和 allPageIndex，AI 在两套分类间摇摆
- **修复**：(1) 停止全部 6 处 domain 写入（lightweight-classifier、at-route-parser、wiki-compiler、routes/todos）；(2) 清理 prompt 中的 existingDomains 和 domainHint；(3) getDimensionSummary 重写为 JOIN wiki_page.title 分组；(4) search 工具 domain 过滤改为 wiki_page.title 匹配（精确优先+ILIKE 回退+通配符转义）；(5) 类型定义移除 domain 字段
- **回归测试**：wiki-compile-prompt.test.ts + wiki-compiler-links.test.ts + lightweight-classifier.test.ts + at-route-parser.test.ts + wiki-page.test.ts — 全部同步更新
- **教训**：废弃一个字段必须彻底——停工具不够，必须同时停字段读写路径。残留的读取路径会让 AI 和用户产生"这个字段还有效"的错觉
- **已提炼**：❌ 首次出现

### [2026-04-13] [bug] Goal/Wiki Page 数据清洗 — 存量脏数据一次性迁移
- **现象**：侧边栏充斥重复目标、空壳页面、孤儿 goal，所有 goal page 平铺在 L3 顶层不分层级
- **根因**：旧 goal_sync 无去重（fix-goal-quality 已修复增量逻辑）；goal page 硬编码 level=3 parent_id=NULL；domain 工具创建的 page 与 classifier 创建的重复
- **修复**：SQL 迁移 067_goal_wiki_data_cleanup.sql，7 步：(1)重复 goal todo 合并 (2)重复 goal page 合并 (3)孤儿 todo 修复 (4)孤儿 page 修复 (5)空壳清理 (6)过期 suggested 清理 (7)embedding/pg_trgm 匹配重挂载
- **回归测试**：goal-cleanup-logic.test.ts（55 个测试）
- **教训**：数据迁移 PL/pgSQL 中 SELECT INTO 的变量类型必须与查询结果匹配——SELECT 多列 INTO 单个变量时必须用 RECORD 类型，不能用 UUID
- **已提炼**：❌ 首次出现

### [2026-04-13] [流程改进] 侧边栏显示优化 — Topic/Goal 分区
- **现象**：侧边栏 topic page 和 goal page 混排，空 page 占位，goal 全在顶层不分层
- **根因**：侧边栏渲染逻辑未按 page_type 分区，排序仅用 level+updatedAt 不考虑活跃度
- **修复**：(1) 前端分为「主题」区和「目标」区；(2) 空 page opacity 弱化+快捷归档；(3) 排序改为 recordCount DESC；(4) goal 在 topic 子树中带 ⭐ 标记
- **教训**：排序优化时注意前端是否有 hardcoded 的分组判断文本（如"其他"），后端改动后端的 fallback 文本要保持一致
- **已提炼**：❌ 首次出现

### [2026-05-30] [bug] 网关 WS/HTTP 端点错配导致录音静默丢失（v0.3.1）
- **现象**：v0.3.1 客户端切换到服务器后，用户录音能看到 ASR 文字识别，但松手后没有日记出现，重启 App 后仍丢失。
- **根因**：env 配的是 `ws://47.99.68.126:3001`（WS upgrade 通），但生产 HTTP API 实际在 `http://v2note.online` 上（nginx 反代）。客户端 `gateway-url.ts:getGatewayHttpUrl()` 用字符串替换从 WS 派生 HTTP URL，得到 `http://47.99.68.126:3001` —— curl exit 52（TCP 通但 HTTP 协议不响应）。captureStore 本地写入 OK，但 sync-orchestrator 推送一直 network 失败，时间线只显示已同步的 server records，所以用户看不到。
- **修复**：
  - 立即：`.env.local` 改为 `ws://v2note.online`，重新构建发布 APK
  - 加固：
    - WS/HTTP URL 解耦（新增 `NEXT_PUBLIC_GATEWAY_HTTP_URL` env + `voicenote:gatewayHttpUrl` localStorage）
    - 新增 `shared/lib/gateway-health.ts` 启动期探针（3 秒超时，AbortController，401/403 不算 unreachable，404/5xx/超时/网络错误才算）
    - SyncStatusBanner 新增 unreachable 分支 + 重试按钮（不暴露 IP/reason 给用户）
    - sync-orchestrator 推送成功/失败联动 markGatewayHealthy/markGatewayUnreachable（autoVm-recovery）
    - 探针单飞防护
- **回归测试**：
  - `shared/lib/gateway-url.test.ts`（14 个）
  - `shared/lib/gateway-health.test.ts`（17 个，含单飞测试）
  - `shared/lib/sync-orchestrator.test.ts`（追加 7 个）
  - `components/layout/sync-status-banner.test.tsx`（追加 9 个）
  - `e2e/fix-gateway-url-mismatch.spec.ts`（4 个行为，E2E 基础设施 hang 暂未跑）
  - 全量 895 测试通过
- **教训**：
  - **WS endpoint 可达 ≠ HTTP endpoint 可达**。反代场景下，WS upgrade 可能在 IP:port 工作但纯 HTTP 路径走域名。env 配置时不能只验证 WS 连通就认为整条链路通。
  - **静默失败的 UX 反模式**：sync-orchestrator 把 network 失败标记为保持 captured + 重试，时间线只读 server records，整个失败被压到调试日志，新用户根本注意不到。任何用户输入失败必须有显式视觉反馈。
  - **诊断信息泄漏 vs 完全隐藏**：spec 一度让 banner 展示 `httpBase` 给用户 → 暴露内网 IP + mobile 端溢出。最终方案：banner 文案脱敏（只说通道异常），完整诊断写 console.warn。
- **已提炼**：❌ 首次出现


### [2026-06-04] [bug] CoachMark 全屏遮罩拦截垂直滑动 + 老用户升级误触发
- **现象**：老用户升级到 v0.3.x 后报告主页无法上下滑动日记列表（横向 tab 切换 + 下拉刷新仍 OK），且莫名触发了点击引导（CoachMark）虽然他们是老用户。
- **根因**：
  1. `components/coach-mark.tsx` 的全屏点击层 `<div style={{position:'fixed', inset:0, zIndex:9998, cursor:'pointer'}} onClick={...} />` 消费整屏 touchmove，垂直 scroll 失效。spotlight 镂空（pointerEvents:none）让局部区域透传，所以下拉刷新和横向 tab 因事件路由差异仍能工作。
  2. `app/page.tsx` 老用户分支只判断了 `onboarded:<uid>=true`，没考虑 `guide-done:<uid>` 是 CoachMark 后引入的 key，所有 v0.1.x/v0.2.x 时代老用户升级后第一次进入都会撞上 setShowGuide(true)。
- **修复**：
  - overlay 改方案 B：onTouchStart/Move/End React JSX prop（默认 passive，不 preventDefault），max(|Δx|,|Δy|) > 10 → swipe → 不前进；≤ 10 → tap → 前进
  - 新增右上角「跳过」按钮（独立于 overlay 渲染，z-index 10001，env(safe-area-inset-top) fallback）
  - 老用户分支（onboarded=true）：默认 setItem guide-done=true 并 setShowGuide(false)，永久不再弹（方案 Z）
  - 抽出 `shared/lib/onboarding-helpers.ts:markGuideDoneIfOldUser` 纯函数，带 try/catch 防 QuotaExceeded
- **Phase 3 对抗审查发现并修复**：
  - C1: swipedRef 未在 touchstart 重置 → touchcancel 后用户卡死 → fix: touchstart 显式重置
  - C2: suppressNextClickRef 布尔残留 → 桌面合法 click 被吞 → fix: 改时间戳窗口（Date.now() + 350ms）
  - C3: 无效 touch 序列（无 touchstart 的 touchend）误判为前进 → fix: touchend 防御 touchStartRef
  - C4: 账号切换后 showGuide 残留 → fix: 老用户分支 setShowGuide(false)
  - M4: rect=null 时跳过按钮不渲染（违反 spec "mount 第一帧即可点"）→ fix: 在 rect 检查前独立返回 skip button
- **回归测试**：
  - `components/__tests__/coach-mark.test.tsx`（追加 9 个）
  - `shared/lib/onboarding-helpers.test.ts`（5 个）
  - `e2e/fix-coach-mark-block-scroll.spec.ts`（3 个行为）
  - 全量 909 测试通过
- **教训**：
  - **全屏 fixed overlay 是手势黑洞**：任何 `position:fixed; inset:0` 上挂 onClick / addEventListener('touchmove') 都要审查是否会消费用户手势。默认应该 `touchAction: 'auto'` + JSX 默认 passive，不能 preventDefault。
  - **新增 localStorage key 必须考虑老用户升级路径**：guide-done 这种功能性标记是 CoachMark 后引入的，所有老用户必然没有。新增同类 key 必须在该 key 不存在时显式定义老用户分支行为（强弹 / 静默标记 / 弹一次跳过）。
  - **touch event 序列防御**：实现 touchstart/move/end 阈值判定时必须考虑 touchcancel、touchend 之外发生（拖到屏幕外）、touchend 无 touchstart 等异常序列。每个 ref 都要列清何时设、何时清。
  - **暴露给桌面端的合成 click 抑制必须用时间窗口而非布尔**：布尔标志会因为某些浏览器不发合成 click 而永久残留。
- **已提炼**：❌ 首次出现


### [2026-06-05] [bug] 虚拟滚动 wrap div 拦截主滚动 — 日记列表无法手动滑动
- **现象**：v0.3.x 用户报告主页日记列表完全无法上下滑动（横向 tab 切换 + 下拉刷新 OK，仅垂直手势/滚轮失效）。
- **根因**：a6ca437（2026-04-23 虚拟滚动 Phase D）在 NotesTimeline 加入 `<div ref={virtualParentRef} className="...overflow-y-auto flex-1">` 作为 virtual list 的 scroll element。但父级 `<main>` 不是 flex 容器（无 `flex` class）→ `flex-1` 失效 → 该 div 高度=内容高度=22000+px → 自己不需要滚。同时它带 `overflow-y-auto` → 浏览器认定为滚动容器候选 → wheel/touchmove 事件被它吞掉，不冒泡到外层 `<main>`，main 的 overflow-y-auto 永远不触发。
- **修复**：
  - useVirtualList 增加 `scrollMargin` 选项透传到 useVirtualizer
  - NotesTimeline 增加 `scrollContainerRef?: RefObject<HTMLElement|null>` prop（外部传入真正的滚动容器）
  - 虚拟列表 parentRef 优先用 scrollContainerRef，scrollMargin = inner wrap 相对 outer 的 offsetTop（ResizeObserver 重测）
  - 内层 wrap div 移除 `overflow-y-auto flex-1` 类
  - app/page.tsx 把 mainScrollRef 作为 scrollContainerRef 传给 NotesTimeline
- **现场验证**（模拟器 CDP）：
  - 修复前：wheel 事件 → main.scrollTop 不变，inner.scrollTop 不变（事件被 wrap 吞）
  - 修复后：wheel → main.scrollTop 从 0 → 400（滚动生效）；滚到底部 main.scrollTop = 14746/14747，virtual list 渲染 items 117-120 正常显示底部4月8日 提交材料等真实日记
- **教训**：
  - `overflow-y-auto` + `flex-1` 是常见配对，但 `flex-1` 在非 flex 父级里失效，会产生看似 flex 但实际不限高的隐患容器。**任何 `overflow-y-auto` 必须配 fixed/constrained height**，否则就是滚动事件黑洞。
  - 引入第三方虚拟滚动（@tanstack/react-virtual）时必须明确：scroll element 是组件**外部传入**的（让组件不假设自己拥有 viewport），否则在嵌套布局里会和其他滚动容器打架。
  - 用户报告无法滑动时不要默认归因到最近的 UI 改动（CoachMark）；要做实际 DOM 探测确认事件链路。本次 fix-1 误以为 CoachMark 是因，实际它只是症状之一。
- **回归测试**：现有 `features/notes/components/notes-timeline-virtual.test.tsx` 21 个测试全绿（验证 scrollContainerRef 注入不破坏既有虚拟滚动行为）
- **已提炼**：❌ 首次出现


### [2026-07-03] [bug] 简报缓存 FK 违规 — daily_briefing 残留 device_id 双路径（fix-briefing-device-fk）
- **现象**：生产 pm2 error 日志反复出现 `[daily-loop] Failed to cache briefing: ... violates foreign key constraint "daily_briefing_device_id_fkey"`。简报表面正常（实时生成兜底），但缓存从未命中，每次打开都重新 AI 生成。
- **根因**：fix-remove-device-id / fix-device-id-cleanup（均标 completed）清理 deviceId 时漏掉简报链路：daily-loop.ts `const uid = userId ?? deviceId` 把 userId 塞进 device_id 列（FK 指向 device 表 → 违规）；repo 保留双路径；proactive/engine.ts 拿 userId 查 device_id 列永远 miss。
- **修复**：迁移 076 删 device_id 列/FK/唯一约束 + user_id NOT NULL + partial index 重建为普通唯一约束；repo 收敛纯 user_id 单路径；daily-loop 加 cacheBriefing helper（无 userId 跳过缓存并告警）；engine 改 findByUserAndDate。生产迁移前存档：172 行中 92 行 user_id IS NULL（历史游客缓存）被清理。
- **回归测试**：daily-loop.test.ts 新增 6 个测试，describe 标注 `regression: fix-briefing-device-fk`
- **教训**：概念级清理（如"全面清除 deviceId"）必须 grep 全仓所有写路径逐表核对约束，不能只清理主链路；ON CONFLICT 与 partial unique index 的匹配是 upsert 高频陷阱（partial 谓词必须出现在 ON CONFLICT 子句中，或索引本身改为普通约束）。
- **已提炼**：❌ 首次出现

### [2026-07-03] [bug] 同步异常横幅遮挡顶栏 + 探针误报无自愈（fix-gateway-url-mismatch 场景 1.6/1.7）
- **现象**：①「同步通道异常」横幅 fixed top-0 z-50 覆盖顶栏，异常期间「待办」tab/「AI 聊天」/侧边栏点击全部被拦截（Playwright 实测 pointer events intercepted）；②nginx /health 误配为静态文件期间，探针失败挂出横幅，但同时刻时间线/待办数据 HTTP 请求全部成功——横幅与真实通道状态矛盾且永不自愈（sync-orchestrator 联动只在有 pending capture 时触发）。
- **根因**：①banner 与各页顶栏都是独立 fixed 定位，banner 不占文档流空间；②健康状态只有「启动探针 + 推送联动」两个信号源，大量成功的数据请求不参与判定。
- **修复**：①CSS 变量方案——banner 高度（含 safe-area，用 paddingTop 纳入盒模型）写入 --sync-banner-height，workspace-header 与 map toolbar 消费偏移；三态单条 invariant；②api.ts request() 挂失/愈钩子：收到响应且 status<500 → markGatewayHealthy（heal 先于 !res.ok 抛错、且先排除 WebView 拦截页 HTML-200）；网络失败/5xx 连续 2 次 → markGatewayUnreachable；③gateway-health 探针振荡防护：探针 unreachable 结果不覆盖更新的 heal 信号。
- **对抗审查发现**（Phase 3，均已修复）：heal 早于 HTML 拦截页守卫会把不可达网关误刷为健康（阻塞级）；--sync-banner-height 不含 safe-area 导致刘海屏 map toolbar 仍被遮挡；重试按钮在 /health 误配场景反复拉起假警报。
- **回归测试**：单测 18 个（api 11 + banner 5 + gateway-health 2）+ E2E 行为 5/6，describe 标注 `regression: fix-gateway-url-mismatch`
- **E2E 过程沉淀**：①registerAndLogin 必须注入 voicenote:gatewayHttpUrl/gatewayUrl 指向本地，否则 .env.local 指生产时路由拦截失效；②dismissOverlaysIfAny 需处理「今日简报」弹窗（关闭 × / 开始今天）；③断言不得依赖与 Given 冲突的网络数据（全断网下待办视图渲染错误态而非时段分组）；④触发失败请求用「搜索」（必发请求无缓存），切 tab 命中缓存不发请求。
- **遗留**：E2E 行为 2 的 capture-syncing-indicator testid 从未实现（时间线同步中占位卡片缺失或 testid 不符），行为 3/4 被 serial 链阻塞——待另行处理。
- **已提炼**：❌ 首次出现

### [2026-07-03] [bug] 时间线缺少「同步中」占位卡片 — 离线捕获在 UI 完全不可见（fix-timeline-capture-placeholder）
- **现象**：同步通道异常/离线时录音或写日记，内容落地 captureStore 本地队列但时间线什么都不显示，用户误以为丢失；E2E fix-gateway-url-mismatch 行为 2 长期红（capture-syncing-indicator 不存在），行为 3/4 被 serial 链阻塞。
- **根因**：fix-cold-resume-silent-loss 只在聊天气泡实现了 syncStatus 指示，日记时间线的对应实现被遗漏（features/notes 零 captureStore 引用）。且 "capture:created" 事件没有任何生产路径派发（sync-bootstrap 的监听器一直是死代码），即使时间线接了 hook 也收不到信号。
- **修复**：①use-pending-captures hook（挂载读取 + 事件刷新 + pending 期间 3s 轮询）；②capture-placeholder-card 复用共享 SyncStatusIndicator；③notes-timeline 三个分支（loading/空态/正常）统一插入占位区（普通 DOM，不卷入虚拟滚动）；④capture:created 收敛为 captureStore.create() 内部派发（单一信号源）。
- **对抗审查发现并修复**：账号隔离缺失——多账号同设备下会短暂展示上一账号的未同步日记正文（机密性回归），refresh 增加 userId===null || userId===当前用户 过滤。
- **回归测试**：19 个单测（hook 10 + 卡片 6 + 时间线 3）+ E2E 行为 2 转绿（行为 1-6 全绿），describe 标注 `regression: fix-timeline-capture-placeholder`
- **教训**：①「共享组件只接了一个消费方」是实现遗漏的高发形态——spec 声称"与 XX 对齐"时必须核实每个消费面都接了；②事件契约（如 capture:created）应由数据源头（store）派发而非各调用方自行补发，否则新路径必漏；③E2E 长期红但被 serial 链掩盖（行为 3-6 did not run 不显眼），CI 应把 did not run 当失败对待。
- **已提炼**：❌ 首次出现

### [2026-09-13] [tech-debt] 技术债清理 — __inbox__ 入口 / structure-panel 孤儿组件 / gateway 37 个预存测试失败
- **现象**：① 后端支持 `wiki_page_id=__inbox__` 但 PC 时间线侧栏无入口；② structure-panel.tsx 改占位后零引用成孤儿；③ gateway 37 个预存测试失败长期存在，污染回归信号。
- **根因**：① fix-cluster-frontend-removal 的 spec 边界承诺未落地（审查记忆遗漏项）；② 重构后未清理调用方归零的组件；③ 四类根因：A. `.query().catch` 链对非 Promise mock 不宽容（825 行编译日志写入是首抛点，830 行 ROLLBACK 为次抛点）；B. digest.test mock 缺 mergeMetadata；C. daily-loop 晚报在 ec6d8e5 重构后不走 buildSystemPrompt，测试断言过期；D. knowledge-lifecycle 随 strike 表 DROP 改 no-op，测试仍测旧行为。
- **修复**：timeline 侧栏加常驻「未整理」入口；删 structure-panel.tsx；A/B 改 try/catch + 补 mock；C/D 删除实现耦合断言，改行为断言或 no-op 契约守护。
- **教训**：
  - **断言内部协作的测试是负资产**：mock 调用断言（buildSystemPrompt 被调用）和 SQL 字符串断言在实现有意重构后全部误报失败，提供假警报并掩盖真实回归。测试写行为契约（输入→输出），不写实现细节。
  - **「预存量失败」必须尽快清零**：37 个长期失败让全量测试失去回归防护意义（狼来了效应），且真实失败数会缓慢漂移（34→37）。
  - **fire-and-forget 写库用 try/catch 而非 .catch 链**：`.query().catch()` 对返回非 Promise 的 mock/实现不宽容，且同步 TypeError 会绕过异步容错意图。
- **回归测试**：app/timeline/page.test.tsx `regression: fix-tech-debt-cleanup` 5 用例；gateway 37 个失败转绿即回归防护；knowledge-lifecycle no-op 契约守护 3 用例。
- **已提炼**：✅（「断言内部协作的测试是负资产」已写入用户记忆 feedback_prefer_e2e_tests）

### [2026-09-14] [bug] 反馈落库静默失败 — feedback.user_id 外键误指 auth.users（feedback-loop Phase 1）
- **现象**：E2E 行为 1 长期红——提交反馈后「感谢反馈」toast 正常出现，但「我的反馈」列表始终显示「还没有提交过反馈」。直接调 API 复现：POST /feedback 返回 200，GET /feedback/mine 返回空 items。
- **根因**：migration 078 的 `feedback.user_id` 外键写成 `REFERENCES auth.users(id)`，但本项目 gateway 自有鉴权体系把用户存在 `app_user` 表（migration 014），全仓其余所有表均引用 `app_user(id)`。注册用户的 id 不在 auth.users 中 → INSERT 违反外键约束（23503）→ 被路由 try/catch 吞掉（设计上落库失败也不打击反馈意愿，仍返回成功）→ 用户看到成功提示但数据从未持久化。
- **修复**：①migration 078 外键改为 `REFERENCES app_user(id) ON DELETE CASCADE`；②对已应用的开发库执行纠正 ALTER（DROP CONSTRAINT feedback_user_id_fkey + ADD 指向 app_user）。
- **回归测试**：E2E feedback-loop 行为 1（提交反馈 → 我的反馈列表显示「已收到」）即回归防护——该测试正是捕获此 bug 的探针，describe 标注 `regression: feedback-loop`。
- **教训**：①「身份体系迁移必须覆盖全链路」陷阱的 DB Schema 层再现——新表外键必须核实指向本项目实际用户表（app_user），不能想当然写 auth.users（Supabase 默认）；②「容错吞异常」设计（落库失败仍返回成功）会掩盖数据层 bug，必须配合 E2E 真实库验证才能暴露，纯 mock 单测无法捕获外键约束问题；③新增 migration 前应 grep 既有表的外键引用范式（`REFERENCES app_user`）保持一致。
- **已提炼**：❌ 首次出现

### [2026-09-14] [bug] 反馈闭环 E2E 调试 — webhook 事件头缺失 + 异步分诊竞态 + 信封臆测（feedback-loop Phase 4）
- **现象**：feedback-loop E2E 行为 2/3 反复红。逐层定位出 4 个独立问题（前 3 个为 E2E 测试自身缺陷，第 4 个为实现潜在竞态）。
- **根因 + 修复**：
  1. **[实现·主因之外] webhook 事件头缺失**：E2E 的 `postWebhook` 只发了 `X-Hub-Signature-256`，漏发 `X-GitHub-Event: issues`。handler 对 `event !== "issues"` 直接返回 200 ignored → 状态从不回流 → 发布登记匹配不到 → 漏发回访通知。修复：postWebhook 补 `X-GitHub-Event: issues` 头（GitHub 真实投递必带）。
  2. **[实现·潜在竞态] markDuplicate 无状态守卫 + 覆盖 github_issue**：异步分诊（processFeedbackAsync）与 E2E 的 link-issue/webhook/release 并发操作同一行。markDuplicate 原无守卫，会在反馈已推进后把状态打回 duplicate，并覆盖 link-issue 设的 github_issue。修复：加 `AND status='received'` 守卫（已推进不回退）+ `github_issue=COALESCE(github_issue,$3)`（不覆盖已关联 issue）。
  3. **[E2E] 响应信封臆测**：测试假设 `/feedback/mine` 与 `/notifications` 返回裸数组或 `.items`，实际分别是 `{items}` 与 `{notifications,unread_count}`。修复：按前端消费方（feedback-sheet/use-notifications）核对真实信封后改正。
  4. **[E2E] 冷启动遮罩 + 描述断言脆弱**：①凌晨「每日回顾」弹窗（fixed inset-0 z-50）拦截侧边栏点击 → 补 dismissOverlays；②列表渲染 `title ?? description`，异步分诊完成后显示 AI 标题而非描述 → 断言从「描述文案」改为「状态文案」（已收到/已修复待确认/已关闭/处理中），消除分诊时序依赖。
- **回归测试**：feedback-loop E2E 5 步连续两次全绿即回归防护。
- **教训**：
  - **诊断脚本必须精确镜像测试**：我的诊断脚本设了 `X-GitHub-Event` 头故一路成功，测试没设故一直失败——诊断与被测对象不一致会严重误导排查方向。
  - **E2E 模拟外部 webhook 必须复现真实发送方的全部头部**（GitHub: X-GitHub-Event + X-Hub-Signature-256 + X-GitHub-Delivery），不能只签名。
  - **写 E2E API 断言前先核对响应信封**：读路由的 `sendJson` 形状或前端消费方，禁止臆测 `.items`/裸数组。
  - **异步管线与测试的并发操作是竞态高发区**：状态机迁移函数应带状态守卫（幂等 + 不回退），写库避免无条件覆盖已有字段。
  - **UI 断言优先锚定确定性内容**（状态文案/按钮），避免锚定会被异步流程替换的内容（描述→AI 标题）。
- **已提炼**：❌ 首次出现

### [2026-09-14] [流程改进] dev server 多实例端口冲突 + 后台任务孤儿化丢失完成通知
- **现象**：跑全量 E2E 期间，用户可见窗口的 gateway 陷入 `EADDRINUSE 0.0.0.0:3001` 崩溃循环（`Worker NNNN died (code=1), restarting` 刷屏）；抢修重启后，harness 把 3 个后台任务（gateway/前端/E2E）标记为 killed，但服务器与 playwright 进程仍存活、E2E 仍在跑，完成通知就此丢失，只能靠独立 Monitor 兜底才得知 E2E 已结束。
- **根因**：① 调试过程中累积了 3 个独立 gateway 实例同时抢 3001——先绑端口的 cluster 主进程静默存活，后起的 worker 反复 `EADDRINUSE` 崩溃重启；② Windows 下 harness kill 后台 bash 任务时只终止了 npm/npx wrapper，孙进程（next-server / gateway cluster 主 / playwright）未被 cascade，成孤儿继续运行，task notification 与实际进程状态脱节。
- **改进**：① 启动 dev server / 跑 E2E 前先 `Get-NetTCPConnection -LocalPort 3000,3001` 查占用，`taskkill /F /T /PID <主进程>` 杀旧实例**进程树**（gateway 是 cluster，必须杀主进程，否则它会重启 worker）再起新实例；② 关键长任务除 task notification 外**另设独立 Monitor 兜底**——轮询关键 PID 退出（`tasklist //FI "PID eq <pid>"`）或日志完成标记，退出即推送末尾摘要，避免盲等孤儿进程。
- **已提炼**：✅ 写入 CLAUDE.md 已知陷阱（[环境] 端口清理 + [流程] Monitor 兜底）

### [2026-09-14] [预存失败] 鸿蒙录音单测 use-audio-recorder base64 断言失败
- **现象**：`features/recording/hooks/__tests__/use-audio-recorder.test.ts` > `should_use_harmony_bridge_audio_when_harmony_platform` 断言 `recordingResult.base64` 为 `"aGVsbG8="`，实际为 `""`。干净工作区（stash 全部改动）上复现，确认为预存失败（引入于 933f508「适配鸿蒙」）。
- **影响**：根目录全量单测 1010 中唯一红；与 ops-dashboard 无关。
- **处置**：本次未修复（属 spec 087 鸿蒙适配域），另行立项或在 087 实施时修复。
- **已提炼**：❌ 首次出现

### [2026-09-14] [预存 bug] releases.ts requireAdmin 抛错被 Router 降级为 500
- **现象**：`gateway/src/routes/releases.ts` 的 `requireAdmin` 抛 `Object.assign(new Error, {status})`，但 Router 只对 `instanceof HttpError` 保留 status，其余一律 500 —— 401/403/503 实际都变成 500，客户端无法区分未认证/非管理员/未配置。
- **发现于**：ops-dashboard 实现期对照 requireAdmin 模式时发现；ops.ts 已改为 handler 内直接 `sendError` 返回正确状态码（未沿用该模式）。
- **处置**：~~本次未修复~~ → **已于 2026-09-15 由 fix-releases-admin-status 修复**（见上方 2026-09-15 条目），最终选 HttpError 抛错模式而非 ops.ts 模式（requireAdmin 为跨 handler 前置函数，抛错模式改动最小）。
- **已提炼**：✅ 已随修复条目提炼
