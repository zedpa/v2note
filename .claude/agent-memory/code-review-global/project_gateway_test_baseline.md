---
name: gateway-test-baseline
description: gateway 全量测试基线已清零（2026-09-13 fix-tech-debt-cleanup），此后任何失败都视为本次回归
metadata:
  type: project
---

gateway 全量 vitest（`cd gateway && npx vitest run`）自 2026-09-13（fix-tech-debt-cleanup）起 **0 失败**（1118 用例全绿）。

原 34~37 个预存量失败（knowledge-lifecycle / wiki-compiler / wiki-compiler-phase14 / daily-loop / digest 的 mock 基建与测试过期问题）已全部修复。

**Why:** 此前审查 diff 时需要区分「失败是预存量还是本次回归」，现在无需区分——任何失败都是新问题。

**How to apply:**
- 审查或验证时 gateway 出现测试失败 → 直接判定与当前改动相关，排查修复，不要归因预存量
- 已知 flaky：`src/routes/todos-f3-sync.test.ts > findTodayInstanceOfTemplate` 在全量并发跑时偶发失败，单跑稳定通过；遇到时先单跑复现确认，仍属待治的 flaky 债
- 前端另有 1 个预存失败：features/recording/hooks/__tests__/use-audio-recorder.test.ts（鸿蒙 bridge 动态 import 场景），与 gateway 无关
