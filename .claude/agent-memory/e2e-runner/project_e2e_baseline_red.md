---
name: e2e-baseline-red
description: Playwright E2E 全量基线是红的（2026-09-15 全量 63 failed / 118 passed， workers=1 串行有效运行），失败多为预存量，非回归；判定新失败需对比分类清单 + 三个环境陷阱（429 限流 / cognitive-wiki 共享账号编译超时 / 低内存 gateway worker 被杀）
metadata:
  type: project
---

2026-09-15 04:20 全量回归（`--workers=1` 串行 1.7h，**有效运行**，零 worker 崩溃）：252 tests = 118 passed / 63 failed / 1 flaky / 14 skipped / 56 did-not-run。failed 清单已存 `.claude/hooks/logs/e2e-baseline-failed-ids.txt`（59 条 0914 基线）与 `e2e-full-run-0915.log`。与 59 基线 diff：新增硬失败仅 5 个且全部定性与昨日 voice 改动无关（见下），基线失败转通过 2 个（command-sheet-tags:121、wiki-batch4-s5:52）。unified-pipeline 190/207/221/242 回落为 failed 属 AI 依赖波动（在基线集内）。

**三个非回归环境陷阱（本次新增定性，下轮全量直接套用）：**
1. **gateway 每 IP 令牌桶限流**（`gateway/src/middleware/rate-limit.ts`，5 token/5 per sec）：全量串行跑时前端 records 列表请求被 429 → 时间线空 → `getByText('录音未处理')` 超时。processing-stuck:75 全量失败、定向重跑直过 = 纯环境。**诊断法：trace 里 `GET /api/v1/records -> 429`。**
2. **cognitive-wiki 共享账号编译时间炸弹**：spec 硬编码 `18793198472`，wiki/compile 是每日**全量**编译；该账号已积累 3000+ record，单次 compile >10min 超测试 timeout，首 attempt 必挂、retry（积压已清）能过（4.1min）。随每次全量运行恶化。**修复方向：spec 改用每次新注册账号（同文件其他 spec 的模式），或 compile 分页。**
3. **低内存下 gateway cluster worker 被杀 → ECONNRESET**：空闲内存 ~2GB 跑长测试时 gateway worker 进程被 OS/commit charge 干掉，in-flight 请求收到 `read ECONNRESET`（recording-display-latency:226）；极端时整个 gateway 挂掉（3001 无 LISTEN，health 000）。**诊断法：`netstat -ano | grep :3001` 无 LISTEN = gateway 已死，判基础设施问题，不修产品代码。**

recording-display-latency:177（行为2 WS asr.done recordId=""）= Python 实时 ASR 在内存压榨下产出空 transcript（gateway asr.ts 419 行空转录分支）。同代码昨日 3/3 + 5/5 全绿，定性环境。ASR 依赖类失败先看机器内存状态。

**Why:** 主 Agent 在 Phase 4 需要区分「预存量失败」与「本次改动回归」，避免误修/误判。74 次 worker 崩溃全是 3221225794，10.5min 收尾：19 passed / 56 failed / 177 did-not-run。结论：空闲 2.3GB 物理内存下**任何** chromium 并行跑法都会触发进程初始化失败（疑 commit charge/页面文件封顶，非单纯物理内存）。19 个非崩溃失败全部落入已记录预存类别（flomo 路径/token 字段/401/别名/import），零产品回归证据。教训：此机器跑全量 E2E 的硬前提是释放 ≥6GB 空闲内存或扩大页面文件；workers 数不是解药。

2026-09-14 22:40 全量回归（fix-processing-stuck，asr 120s 超时 + sweep-stale-records 分流 + /ops/sweep-stale 端点）：**运行无效，作废**。系统内存不足（16GB 仅剩 ~2.9GB free）导致 playwright worker 大面积崩溃 `worker process exited unexpectedly (code=3221225794 = 0xC0000142 STATUS_DLL_INIT_FAILED)`，47 次 worker 崩溃、仅 11.9min 即收尾：45 passed / 59 failed / 4 skipped / **144 did-not-run**（远超正常 ~56）。59 failed 中约 23 个直接死于 worker 崩溃（含本次改动相关 processing-stuck:75、recording-display-latency:121，均 0ms 未执行测试代码、无 artifact），其余均为下方已记录预存类别。零产品回归证据。教训：全量 E2E 前检查空闲内存（≥6GB 再跑 8 workers），否则降 `--workers=2~4`；harness 低内存会连带 kill 后台监控任务，需重新挂 Monitor。

2026-09-14 全量回归（fix-recording-display-latency 录音上屏延迟修复后，工作区未提交改动 fab.tsx/fab-capture/capture-store/use-notes/sync-orchestrator/gateway asr+records+index+client-id）：247 tests = 117 passed / 54 failed / 7 flaky / 16 skipped / 56 did-not-run（23.0min，8 workers）。与当日早些基线逐项 diff failed ID：**零新增回归**；唯一新增失败 wiki-batch4-s5:139（行为4 /wiki/suggestions 期望裸数组、gateway 实际返回 `{suggestions}` 对象）属下方已记录的 suggestions 契约漂移同族，与本次改动文件无交集（疑昨日经 404→skip 分支记为 skipped）。基线失败转通过 6 个：command-sheet-tags:121、unified-pipeline 190/207/221/242（AI 依赖）、wiki-batch4-s5:52。新 spec recording-display-latency 3/3 通过（行为3 首 attempt 因 gateway 429 限流 flaky，retry 通过；行为1/2 直过）。fix-cold-resume-silent-loss 行为1/场景7.x 的 FAB locator 失败在基线 failed 清单内（FAB button 无 aria-label/testid 匹配 `[data-testid="fab-record"],[aria-label*="录音"]`，HEAD 代码同样如此），为测试 locator 预存问题，与 fab.tsx 本次改动无关。

2026-09-14 全量基线（ops-dashboard 合入后）：247 tests = 111 passed / 59 failed / 7 flaky / 11 skipped / 59 did-not-run（34.7min，8 workers）。failed 仍为 59 且清单与下方 2026-09-13 分类逐项吻合 → 无回归；ops-dashboard 3/3 通过。「did not run」是 beforeAll/串行 setup 用例（如 voice-todo-ext-e3b「注册并创建测试待办」、cold-start-welcome「注册新账号」）失败后的级联未执行，属既有现象的报表呈现，非新问题。

2026-09-13 全量 `npx playwright test` 基线：59 failed / 8 flaky / 11 skipped / 103 passed（26.8min，8 workers）。除 fix-tech-debt-cleanup 新增 spec 外，e2e/ 目录无任何改动，且当时工作区 diff 仅含时间线侧栏按钮 + structure-panel 删除 + gateway 测试基建，故以下失败均为**预存量**，不视为回归。

**Why:** 主 Agent 在 Phase 4 需要区分「预存量失败」与「本次改动回归」，避免误修/误判。

**How to apply:**
- 全量 E2E 出现以下模式 → 直接归为预存量基线，不重复诊断：
  - `harmony-platform-adapt`（6 个）：page.evaluate 里 `import('@/shared/lib/platform')` 别名在浏览器不可解析
  - `pull-to-refresh` E6-E9：touchscreen 使用但未启用 hasTouch context
  - `core-pipeline` P2 flomo：硬编码作者旧机器路径 `C:\Users\zedpa\Desktop\...`
  - `onboarding-guide`：evaluate 读 localStorage 时页面还是 about:blank（先注入后 goto）
  - `domain-deprecation`、`sidebar-display-optimize` 部分：用旧字段 `loginBody.token`（现应为 `accessToken`）→ 401
  - `morning-briefing-fix`（4 个）：`/api/v1/daily/briefing` 不接受 X-Device-Id 设备鉴权 → 401（curl 可复现）
  - `wiki-phase11` 行为7/8、wiki-batch4 s5/s8/s9：wiki page 创建/重命名/移动/suggestions API 契约漂移 + 共享库数据缺 page_type 字段
  - `unified-pipeline`（7 个）：AI Layer3 产出 0 strikes（AI 输出依赖）
  - `cold-start-welcome`/`p1`/`todo-ui-redesign` E2E-0：新账号流程卡在 onboarding「你好，怎么称呼你？」；期望文案「你好，我是路路」与现 UI「你好」不符（locator 过期）
  - `fix-tech-debt-cleanup` Step 2：测试自身 bug — 用 `POST /api/v1/records`（不含 content 列、status 默认 'uploading'），应改用 `POST /api/v1/records/manual`（useAi:false → status 'completed'）
- 已知良好契约：`wiki_page_id=__inbox__` 后端过滤正常（wiki-phase11 行为9 通过）
- 相关：[[gateway-test-baseline]]（gateway vitest 已清零，任何失败都是新问题）
