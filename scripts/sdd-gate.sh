#!/bin/bash
# ============================================================
# sdd-gate.sh — pre-commit 兜底检查
#
# 在 git commit 前校验暂存内容。
#
# 检查项（仅针对 staged 文件）：
#   G0. staged 文件内容不得含疑似硬编码密钥（sk-/JWT/LTAI/私钥块）
#   G1. 业务实现 diff（features/ gateway/src/ 非 test）必须有对应 e2e/*.spec.ts
#       存在（仓库中任意，不限本次提交）
#   G2. fix-*.md 标为 completed → 必须同提交 touch backport 指向的主 spec
#   G3. 改动到的 specs/*.md 必须通过 spec-lint
#
# ============================================================

set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

RED='\033[0;31m'; GREEN='\033[0;32m'; NC='\033[0m'

STAGED=$(git diff --cached --name-only --diff-filter=ACMR)
[[ -z "$STAGED" ]] && { echo "无 staged 文件，跳过"; exit 0; }

FAIL=0

# ============ G0. 密钥扫描（fix-hardcoded-secret） ============
if command -v node >/dev/null 2>&1; then
  if ! OUT=$(node scripts/check-secrets.mjs --staged 2>&1); then
    echo -e "${RED}✗ G0${NC} staged 文件中检测到疑似硬编码密钥："
    echo "$OUT" | sed 's/^/       /'
    FAIL=$((FAIL + 1))
  else
    echo -e "${GREEN}✓ G0${NC} 密钥扫描通过"
  fi
else
  echo -e "${RED}✗ G0${NC} 未找到 node，密钥扫描未执行 — 本次提交不受 G0 保护"
  echo "       安装 Node.js 后重新提交"
  FAIL=$((FAIL + 1))
fi

# ============ G1. 业务实现 → E2E 必须存在 ============
BIZ_IMPL=$(echo "$STAGED" | grep -E '^(features/|gateway/src/)' | grep -vE '\.(test|spec)\.' || true)
if [[ -n "$BIZ_IMPL" ]]; then
  if [[ -z "$(find e2e -name "*.spec.ts" -type f -print -quit 2>/dev/null)" ]]; then
    echo -e "${RED}✗ G1${NC} 本次提交含业务实现但 e2e/ 目录没有任何 *.spec.ts"
    echo "     文件：$(echo "$BIZ_IMPL" | head -3 | tr '\n' ' ')..."
    FAIL=$((FAIL + 1))
  fi
fi

# ============ G2. fix-*.md completed → 主 spec 必须同 commit touch ============
while IFS= read -r -d '' fix; do
    [[ "$fix" =~ ^specs/fix-[^/]+\.md$ ]] || continue
    FIX_CONTENT=$(git show ":$fix")
    STATUS=$(awk '/^---\r?$/{c++; next} c==1 && /^status:/{sub(/^status:[[:space:]]*/,""); gsub(/["\r]/,""); print $1; exit}' <<< "$FIX_CONTENT")
    [[ "$STATUS" != "completed" ]] && continue

    BACKPORT=$(awk '/^---\r?$/{c++; next} c==1 && /^backport:/{sub(/^backport:[[:space:]]*/,""); gsub(/["\r]/,""); print; exit}' <<< "$FIX_CONTENT")

    if [[ -z "$BACKPORT" || "$BACKPORT" == "null" || "$BACKPORT" == "UNKNOWN" || "$BACKPORT" == "GRANDFATHERED" ]]; then
      echo -e "${RED}✗ G2${NC} $fix 为 completed 但缺 backport 字段"
      FAIL=$((FAIL + 1))
      continue
    fi

    MAIN_REL="${BACKPORT%%#*}"
    MAIN_PATH="specs/$MAIN_REL"
    git cat-file -e ":$MAIN_PATH" 2>/dev/null || MAIN_PATH="$MAIN_REL"

    if [[ "$MAIN_PATH" == "$fix" || "$MAIN_PATH" != *.md ]] || ! git cat-file -e ":$MAIN_PATH" 2>/dev/null; then
      echo -e "${RED}✗ G2${NC} $fix backport 指向 '$BACKPORT' 但找不到主 spec"
      FAIL=$((FAIL + 1))
      continue
    fi

    if GIT_LITERAL_PATHSPECS=1 git diff --cached --quiet --diff-filter=ACMR -- "$MAIN_PATH"; then
      echo -e "${RED}✗ G2${NC} $fix 为 completed，但本次提交未同步修改主 spec '$MAIN_PATH'"
      echo "       请把 fix 中新增/变更的场景、边界同步到主 spec，再 git add $MAIN_PATH"
      FAIL=$((FAIL + 1))
    fi
done < <(git diff --cached --name-only --diff-filter=ACMR -z -- specs/)

# ============ G3. spec-lint（仅 staged 的 spec） ============
if ! git diff --cached --quiet --diff-filter=ACMR -- ':(glob)specs/**/*.md' ':(exclude)specs/_archive/'; then
  if ! OUT=$(npm run --silent spec:lint -- --staged 2>&1); then
    echo -e "${RED}✗ G3${NC} spec-lint 未通过："
    echo "$OUT" | sed 's/^/       /'
    FAIL=$((FAIL + 1))
  fi
fi

echo ""
if [[ $FAIL -gt 0 ]]; then
  echo -e "${RED}sdd-gate 阻断提交（$FAIL 项违规）${NC}"
  exit 1
fi

echo -e "${GREEN}✓ sdd-gate 通过${NC}"
exit 0
