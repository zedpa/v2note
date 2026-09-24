---
id: "fix-hardcoded-secret"
title: "Fix: DashScope API Key 硬编码进 git 历史导致被盗 — 清除 + pre-commit 密钥扫描拦截"
status: completed
domain: infra
risk: medium
dependencies: ["process-sdd-guardrails.md"]
backport: process-sdd-guardrails.md#Phase D
created: 2026-09-24
updated: 2026-09-24
---

# Fix: 硬编码密钥泄露 — 清除 + Git 拦截机制

## Bug 现象

`gateway/scripts/ab-model-test.mjs` 第 11 行将 DashScope API Key 以字符串 fallback 形式硬编码（`sk-c360…`，已脱敏），随 commit `2467c35` 进入 git 历史并推送到 GitHub。该 key 已被盗用（用户已确认泄露源头即此处）。

根因：
1. 脚本为图省事把真实 key 写为 `process.env.X || "sk-真实key"` 的 fallback
2. 仓库没有任何密钥扫描机制，pre-commit 只检查 SDD 流程合规（sdd-gate G1-G3），不检查内容中的密钥
3. 全历史扫描确认：`sk-` 类密钥仅此一处（根目录 `test-edge-function.mjs` 另有 legacy Supabase anon JWT，anon key 设计上可公开，但仍应统一为 publishable key 形式）

## 修复方案

1. **清除硬编码**：`ab-model-test.mjs` 改为强制读取 `DASHSCOPE_API_KEY` 环境变量，缺失时明确报错退出
2. **删除重复脚本**：根目录 `test-edge-function.mjs` 是 `scripts/test-edge-function.mjs` 的旧版分叉（含 legacy anon JWT），无任何引用，删除
3. **新增密钥扫描器** `scripts/check-secrets.mjs`：扫描 staged 文件内容，命中高危模式则阻断提交
4. **接入 pre-commit**：`sdd-gate.sh` 增加 G0 检查调用扫描器
5. **沉淀教训**：`docs/pitfalls/secrets.md` + CLAUDE.md 已知陷阱 + buglog

⚠️ git 历史中的 key 无法通过删代码消除，**轮换 key 是唯一止血手段**（用户侧操作）。历史重写（git filter-repo）可选，不强制。

## 1. 密钥清除

### 场景 1.1: 脚本不再携带硬编码密钥
```
假设 (Given)  开发者克隆仓库后未配置 DASHSCOPE_API_KEY 环境变量
当   (When)   运行 node gateway/scripts/ab-model-test.mjs
那么 (Then)   脚本立即退出并打印明确错误，提示需要设置 DASHSCOPE_API_KEY
并且 (And)    脚本源码中不存在任何 sk- 开头的密钥字面量
```

### 场景 1.2: 旧版重复脚本移除
```
假设 (Given)  仓库中曾存在与 scripts/ 下重复且含 legacy JWT 的根目录 test-edge-function.mjs
当   (When)   打开仓库根目录查找 edge function 测试脚本
那么 (Then)   只存在 scripts/test-edge-function.mjs 一个版本，使用 sb_publishable_ 形式的公开 key
```

## 2. Pre-commit 密钥扫描（G0 检查）

### 场景 2.1: 提交含密钥的文件被阻断
```
假设 (Given)  开发者在任意代码文件中写入了疑似密钥（sk- / JWT / LTAI / 私钥块）
当   (When)   执行 git add 和 git commit
那么 (Then)   提交被阻断，输出命中文件的名称、行号和命中的规则名
并且 (And)    密钥本身被打码显示（不完整回显，避免二次污染终端/日志）
```

### 场景 2.2: 正常文件不受影响
```
假设 (Given)  开发者修改的文件不含任何密钥模式
当   (When)   执行 git commit
那么 (Then)   G0 检查静默通过，不影响现有 G1-G3 流程
```

### 场景 2.3: 豁免规则避免误伤
```
假设 (Given)  文件内容为以下之一：占位符（sk-your-key / sk-xxx）、Supabase sb_publishable_ 公开 key、日志文件、二进制/构建产物
当   (When)   执行 git add 和 git commit
那么 (Then)   扫描器放行，不误报
```

## 验收行为（E2E 锚点）

> 本 fix 为构建/工具链改动，无 UI 用户行为，验收以手动命令验证替代 Playwright。

### 行为 1: 无 key 运行脚本 → 明确报错
1. 在终端不设置 DASHSCOPE_API_KEY，运行 `node gateway/scripts/ab-model-test.mjs`
2. 进程退出码非 0，错误信息包含 "DASHSCOPE_API_KEY"
3. 设置环境变量后脚本正常进入测试流程

### 行为 2: 提交假密钥 → 被拦截
1. 新建临时文件，写入构造的假密钥（如 `"sk-" + "a".repeat(32)` 的形式）
2. `git add` 后执行 `git commit`
3. pre-commit 输出阻断信息，含文件名和行号，提交失败
4. 删除临时文件后提交恢复通畅

### 行为 3: 正常提交 → 不受影响
1. 修改任意普通源码文件并提交
2. sdd-gate 输出 G0 通过，commit 成功

## 边界条件

- [ ] 扫描器自身源码含密钥正则字面量 → 不得自我命中（正则源码形式不匹配自身模式）
- [ ] 单元测试中的假密钥用字符串拼接构造，源码中不出现可命中的字面量（⚠️ 含测试名：`should_detect_ghp_token_...` 这种名字本身会命中 ghp_ 规则）
- [ ] sk- 字符类含 `-_` 后会命中 CSS 类名链（sk-image-conic-from-pos）→ 附加启发式：必须含 16+ 位连续字母数字尾段才算密钥
- [ ] 大文件（>1MB）与二进制扩展名跳过扫描
- [ ] `.claude/hooks/logs/`、`*.log`、`test-results/`、构建产物目录豁免
- [ ] 每行可用 `// secrets-allow` 注释显式豁免（用于确需保留的样例）
- [ ] 紧急旁路：`SDD_SKIP=1` / `git commit --no-verify`（与现有机制一致）
- [ ] Windows 环境：扫描器用 Node 实现，不依赖 grep/find，保证跨平台
- [ ] **CRLF 陷阱**：vitest 对 CRLF 行尾的 .mjs 测试文件会报无定位的 `SyntaxError: Invalid or unexpected token`，扫描器/测试文件必须保持 LF 行尾

## 接口约定

```typescript
// scripts/check-secrets.mjs 导出（供单元测试）
interface SecretFinding {
  file: string;
  line: number;
  rule: string;      // 规则名，如 "generic-sk-key"（含 sk-proj/sk-ant 变体）| "github-pat" | "jwt-token" | "aliyun-access-key" | "private-key-block"
  preview: string;   // 打码后的命中片段（前 8 字符 + …）
}

// 纯函数：扫描单文件内容，返回命中列表
function scanContent(content: string, filePath: string): SecretFinding[]

// CLI：node scripts/check-secrets.mjs [--staged]
// --staged：扫描 git diff --cached 的文件（pre-commit 模式）
// 无参数：扫描工作区全部 tracked 文件
// 退出码：0=干净，1=发现密钥
```

## 回归测试要求

- 必须为扫描器留下永久性单元测试，describe 块标注 `regression: fix-hardcoded-secret`
- 覆盖：sk- key 命中、JWT 命中、LTAI 命中、私钥块命中、占位符豁免、sb_publishable_ 豁免、干净文件通过、secrets-allow 注释豁免

## 备注

- 泄露 key 的轮换 + 阿里云调用日志核查由用户在控制台完成，不在本 fix 范围
- 后续可考虑接入 gitleaks CI 做全历史扫描，本 fix 先做增量（staged）拦截
