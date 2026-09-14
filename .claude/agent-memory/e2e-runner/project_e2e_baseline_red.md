---
name: e2e-baseline-red
description: Playwright E2E 全量基线是红的（2026-09-13 全量 59 failed / 8 flaky / 103 passed），失败多为预存量，非回归；判定新失败需对比分类清单
metadata:
  type: project
---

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
