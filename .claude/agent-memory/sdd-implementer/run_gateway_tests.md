---
name: run-gateway-tests-from-root
description: 从项目根目录运行 gateway 测试的正确姿势（cwd 不持久，cd 会丢）
metadata:
  type: feedback
---

运行 gateway 后端测试：每个 Bash 调用之间 cwd 会重置到项目根目录，而根目录 vitest.config.ts 只 include 前端测试，直接 `npx vitest run src/...` 会报 "No test files found"。

**Why:** 曾连续多次因 cwd 重置导致 gateway 测试找不到文件；`cd gateway && ...` 在同一个命令里可用但容易被遗忘。

**How to apply:** 从根目录用 `npx vitest run --root gateway --config vitest.config.ts src/xxx.test.ts`（root 设为 gateway 后 include 的 `src/**/*.test.ts` 即指向 gateway/src）。gateway 全量基线见 [[gateway-test-baseline]]（code-review-global 记忆）：todos-f3-sync 的 findTodayInstanceOfTemplate 全量并发下偶发失败、单跑稳定，是已知 flaky，不算回归。
