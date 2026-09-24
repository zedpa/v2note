#!/usr/bin/env node
/**
 * check-secrets.mjs — 硬编码密钥扫描器（pre-commit G0 检查）
 *
 * 背景（fix-hardcoded-secret）：DashScope API Key 曾被硬编码进
 * gateway/scripts/ab-model-test.mjs 并推送至 GitHub 导致被盗。
 * 本脚本在 commit 前扫描 staged 文件内容，命中高危模式则阻断提交。
 *
 * 用法：
 *   node scripts/check-secrets.mjs --staged   # pre-commit 模式：扫描 git 暂存区
 *   node scripts/check-secrets.mjs            # 全量模式：扫描工作区全部 tracked 文件
 *
 * 退出码：0 = 干净，1 = 发现疑似密钥
 *
 * 豁免规则：
 *   - 占位符（sk-xxx… / 含 your 的模板 key）
 *   - token 级豁免 sb_publishable_（Supabase 公开 key）
 *   - sk- 匹配需含 16+ 位连续字母数字尾段（排除 CSS 类名链等短分段文本）
 *   - 行尾或行内 secrets-allow 注释
 *   - *.log / .claude/hooks/logs/ / test-results/ / 构建产物目录 / 二进制扩展 / >1MB 文件
 *
 * 纯 Node 实现，跨平台（Windows 可跑），不依赖 grep/find。
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

/** 超过 1MB 的文件跳过扫描 */
const MAX_FILE_SIZE = 1024 * 1024;

/**
 * 高危密钥模式。
 * 注意：正则源码形式不会匹配自身字面量（元字符打断了匹配序列），
 * 并有回归测试 should_not_self_match_when_scanning_scanner_own_source 保证。
 */
const RULES = [
  // 通用 sk- 前缀 API key（DashScope/OpenAI sk-proj/Anthropic sk-ant 等），20+ 位，含连字符与下划线变体
  { name: "generic-sk-key", re: /sk-[A-Za-z0-9_-]{20,}/g },
  // GitHub Personal Access Token
  { name: "github-pat", re: /(?:ghp|github_pat)_[A-Za-z0-9_]{20,}/g },
  // 三段式 JWT（payload 以 eyJ 开头是 base64url 的 {" 前缀）
  { name: "jwt-token", re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  // 阿里云 AccessKey ID
  { name: "aliyun-access-key", re: /LTAI[A-Za-z0-9]{12,}/g },
  // PEM 私钥块头
  { name: "private-key-block", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
];

/** 二进制/不可文本扫描的扩展名 */
const BINARY_EXT =
  /\.(png|jpe?g|gif|webp|ico|icns|pdf|zip|gz|tgz|tar|7z|rar|woff2?|ttf|otf|eot|mp[34]|wav|ogg|mov|avi|exe|dll|so|dylib|bin|dat|pyc|class|jar|lockb)$/i;

/**
 * 路径级豁免：日志、构建产物、二进制等
 * @param {string} filePath
 */
export function isExemptPath(filePath) {
  const p = String(filePath).replace(/\\/g, "/");
  if (!p) return false;
  if (/\.log$/i.test(p)) return true;
  if (p.includes(".claude/hooks/logs/")) return true;
  if (p.includes("test-results/")) return true;
  if (/(^|\/)(\.next|dist|out|node_modules)\//.test(p)) return true;
  // 鸿蒙端打包产物 js
  if (p.includes("harmony/public/") && /\.js$/i.test(p)) return true;
  if (BINARY_EXT.test(p)) return true;
  return false;
}

/**
 * 占位符判定：sk-xxxx… / 含 your 的模板 key / 含 < > 的模板
 * @param {string} token
 */
function isPlaceholder(token) {
  if (/^sk-[x*]+$/i.test(token)) return true;
  if (/your/i.test(token)) return true;
  if (token.includes("<") || token.includes(">")) return true;
  return false;
}

/**
 * @typedef {Object} SecretFinding
 * @property {string} file
 * @property {number} line
 * @property {string} rule    规则名
 * @property {string} preview 打码片段（前 8 字符 + …）
 */

/**
 * 纯函数：扫描单文件内容，返回命中列表
 * @param {string} content
 * @param {string} filePath
 * @returns {SecretFinding[]}
 */
export function scanContent(content, filePath = "") {
  if (typeof content !== "string" || content.length === 0) return [];
  if (isExemptPath(filePath)) return [];
  if (content.length > MAX_FILE_SIZE) return [];

  const findings = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // 行级豁免：显式注释逃生口
    if (line.includes("secrets-allow")) continue;

    for (const { name, re } of RULES) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line)) !== null) {
        const token = m[0];
        // token 级豁免：Supabase 公开 key（设计上可暴露，安全靠 RLS）
        if (token.startsWith("sb_publishable_")) continue;
        if (isPlaceholder(token)) continue;
        // sk- 规则附加启发式：真实密钥含 16+ 位连续字母数字随机尾段；
        // CSS 类名链（如 sk-image-conic-from-pos，分段均很短）不算密钥
        if (name === "generic-sk-key" && !/[A-Za-z0-9]{16,}/.test(token)) continue;
        findings.push({
          file: filePath,
          line: i + 1,
          rule: name,
          // 打码：只显示前 8 字符，避免密钥二次进入终端/日志
          preview: token.slice(0, 8) + "…",
        });
      }
    }
  }
  return findings;
}

// ==================== CLI ====================

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/** 暂存区文件列表（新增/复制/修改/重命名） */
function listStagedFiles() {
  return git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]).split("\0").filter(Boolean);
}

/** 读取暂存区版本的文件内容（而非工作区，保证扫描的就是要提交的内容） */
function readStagedContent(file) {
  try {
    return git(["show", `:${file}`]);
  } catch {
    return null;
  }
}

/** 全部 tracked 文件 */
function listTrackedFiles() {
  return git(["ls-files", "-z"]).split("\0").filter(Boolean);
}

function readWorktreeContent(file) {
  try {
    const stat = fs.statSync(file);
    if (stat.size > MAX_FILE_SIZE) return null;
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function main() {
  const stagedMode = process.argv.includes("--staged");
  const files = stagedMode ? listStagedFiles() : listTrackedFiles();

  const all = [];
  for (const file of files) {
    if (isExemptPath(file)) continue;
    const content = stagedMode ? readStagedContent(file) : readWorktreeContent(file);
    if (content == null) continue;
    all.push(...scanContent(content, file));
  }

  if (all.length === 0) {
    process.exit(0);
  }

  console.error(`✗ 检测到 ${all.length} 处疑似硬编码密钥：`);
  for (const f of all) {
    console.error(`  ${f.file}:${f.line}  [${f.rule}]  ${f.preview}`);
  }
  console.error("");
  console.error("处理方式：");
  console.error("  1. 移除密钥，改为读取环境变量；");
  console.error("  2. 确需保留的样例，在行尾添加 secrets-allow 注释豁免；");
  console.error("  3. 已泄露的密钥必须立即到对应平台轮换。");
  process.exit(1);
}

const invokedAsMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedAsMain) {
  main();
}
