---
name: gateway-test-baseline
description: gateway 全量测试存在 34 个预存量失败（mock 基建问题），审查时不要误判为本次回归
metadata:
  type: project
---

gateway 全量 vitest（`cd gateway && npx vitest run`）在干净树上即有约 34 个失败 / 1085 通过（2026-06 基线）。

失败集中在：`knowledge-lifecycle.test.ts`、`wiki-compiler.test.ts`、`wiki-compiler-phase14.test.ts`、`daily-loop.test.ts`、`digest.test.ts`。

根因是测试 mock 基建问题，与业务逻辑无关：
- `client.query(...).catch is not a function`（mock 的 client.query 返回值没有 .catch）
- `recordRepo.mergeMetadata is not a function`（mock 漏了方法）

**Why:** 审查 diff 时若触及上述文件（尤其 wiki-compiler.ts），全量测试失败会被误判为本次改动引入的回归。

**How to apply:** 审查报告判断「失败是否本次引入」时，先比对失败文件是否在本基线清单内；若触及的实现文件对应的测试在清单内，用 `git stash push -- <impl-file>` 还原后单跑该测试，确认失败与改动无关（失败用例相同即证明预存量）。这是已验证过的对照实验手法。
