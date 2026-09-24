#!/usr/bin/env node
/**
 * check-secrets 单元测试（regression: fix-hardcoded-secret）
 *
 * 背景：DashScope API Key 曾被硬编码进 gateway/scripts/ab-model-test.mjs
 * 并推送至 GitHub 导致被盗。本扫描器作为 pre-commit G0 检查，防止复发。
 *
 * ⚠️ 所有假密钥一律用字符串拼接构造，源码中禁止出现能命中规则的完整字面量
 * （本文件的提交本身会经过该扫描器）。
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { scanContent } from "./check-secrets.mjs";

// —— 拼接构造的假密钥（不得写成完整字面量） ——
const FAKE_SK = "sk-" + "a".repeat(32);
const FAKE_JWT = "eyJ" + "a".repeat(10) + "." + "b".repeat(10) + "." + "c".repeat(10);
const FAKE_LTAI = "LTAI" + "a".repeat(16);
const FAKE_PEM_LINE = "-----BEGIN " + "PRIVATE KEY-----";
const PLACEHOLDER_SK = "sk-" + "x".repeat(24);

describe("check-secrets (regression: fix-hardcoded-secret)", () => {
  it("should_detect_generic_sk_key_when_content_contains_long_sk_token", () => {
    const content = `const key = "${FAKE_SK}";`;
    const findings = scanContent(content, "src/foo.ts");
    expect(findings).toHaveLength(1);
    expect(findings[0].rule).toBe("generic-sk-key");
    expect(findings[0].file).toBe("src/foo.ts");
    expect(findings[0].line).toBe(1);
  });

  it("should_detect_jwt_token_when_content_contains_three_segment_token", () => {
    const content = `const t = "${FAKE_JWT}";`;
    const findings = scanContent(content, "src/auth.ts");
    expect(findings).toHaveLength(1);
    expect(findings[0].rule).toBe("jwt-token");
  });

  it("should_detect_aliyun_access_key_when_content_contains_LTAI_token", () => {
    const content = `const ak = "${FAKE_LTAI}";`;
    const findings = scanContent(content, "src/oss.ts");
    expect(findings).toHaveLength(1);
    expect(findings[0].rule).toBe("aliyun-access-key");
  });

  it("should_detect_private_key_block_when_content_contains_pem_header", () => {
    const content = [FAKE_PEM_LINE, "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", "-----END " + "PRIVATE KEY-----"].join("\n");
    const findings = scanContent(content, "certs/key.pem");
    expect(findings.some((f) => f.rule === "private-key-block")).toBe(true);
  });

  it("should_mask_preview_when_secret_is_found", () => {
    const content = `const key = "${FAKE_SK}";`;
    const findings = scanContent(content, "src/foo.ts");
    expect(findings[0].preview).toBe(FAKE_SK.slice(0, 8) + "…");
    expect(findings[0].preview).not.toContain(FAKE_SK);
    expect(findings[0].preview.length).toBeLessThan(FAKE_SK.length);
  });

  it("should_report_correct_line_number_when_secret_is_on_later_line", () => {
    const content = ["// line1", "// line2", `const key = "${FAKE_SK}";`].join("\n");
    const findings = scanContent(content, "src/foo.ts");
    expect(findings).toHaveLength(1);
    expect(findings[0].line).toBe(3);
  });

  it("should_exempt_placeholder_when_sk_followed_by_x_chars", () => {
    const content = `const key = "${PLACEHOLDER_SK}"; // 占位符`;
    const findings = scanContent(content, "src/config.ts");
    expect(findings).toHaveLength(0);
  });

  it("should_exempt_line_when_it_contains_sb_publishable_public_key", () => {
    // sb_publishable_ 公开 key 本身不匹配任何规则，且不产生行级豁免副作用
    const content = `const anon = "sb_publishable_${FAKE_JWT.replace(/\./g, "")}";`;
    const findings = scanContent(content, "src/supabase.ts");
    expect(findings).toHaveLength(0);
  });

  it("should_still_detect_real_secret_when_same_line_has_sb_publishable_key", () => {
    // token 级豁免：publishable key 存在不能掩盖同行的真实密钥（review MINOR-3）
    const content = `const a = "sb_publishable_x", b = "${FAKE_SK}";`;
    const findings = scanContent(content, "src/supabase.ts");
    expect(findings).toHaveLength(1);
    expect(findings[0].rule).toBe("generic-sk-key");
  });

  it("should_detect_openai_proj_key_when_sk_followed_by_dashes_and_underscores", () => {
    // OpenAI 现行格式 sk-proj-xxx（review MAJOR-1：字符类必须含 - 和 _）
    const content = `const key = "${"sk-proj-" + "Ab1".repeat(11)}";`;
    const findings = scanContent(content, "src/ai.ts");
    expect(findings).toHaveLength(1);
    expect(findings[0].rule).toBe("generic-sk-key");
  });

  it("should_detect_anthropic_key_when_sk_ant_format_present", () => {
    const content = `const key = "${"sk-ant-api03-" + "a".repeat(24)}";`;
    const findings = scanContent(content, "src/ai.ts");
    expect(findings).toHaveLength(1);
    expect(findings[0].rule).toBe("generic-sk-key");
  });

  it("should_not_flag_css_class_chain_when_segments_are_short", () => {
    // CSS 类名链（分段均 <16 位字母数字）不是密钥——防止 widening 字符类后误伤打包产物
    const content = `const cls = "${"sk-image-conic-from-pos"}";`;
    const findings = scanContent(content, "assets/index.js");
    expect(findings).toHaveLength(0);
  });

  it("should_detect_gh_pat_token_when_pat_present", () => {
    const content = `const pat = "${"ghp_" + "a".repeat(36)}";`;
    const findings = scanContent(content, "src/ci.ts");
    expect(findings).toHaveLength(1);
    expect(findings[0].rule).toBe("github-pat");
  });

  it("should_exempt_line_when_it_has_secrets_allow_comment", () => {
    const content = `const example = "${FAKE_SK}"; // secrets-allow 文档样例`;
    const findings = scanContent(content, "docs/sample.ts");
    expect(findings).toHaveLength(0);
  });

  it("should_pass_clean_file_when_no_secret_patterns_present", () => {
    const content = [
      'import { describe, it } from "vitest";',
      "",
      "export function add(a, b) {",
      "  return a + b;",
      "}",
    ].join("\n");
    const findings = scanContent(content, "src/math.ts");
    expect(findings).toHaveLength(0);
  });

  it("should_skip_log_files_when_path_ends_with_log", () => {
    const content = `leaked: ${FAKE_SK}`;
    expect(scanContent(content, "gateway/debug.log")).toHaveLength(0);
  });

  it("should_skip_hooks_logs_when_path_under_claude_hooks_logs", () => {
    const content = `leaked: ${FAKE_SK}`;
    expect(scanContent(content, ".claude/hooks/logs/e2e-full-run.log")).toHaveLength(0);
  });

  it("should_skip_build_output_when_path_under_dist_or_node_modules", () => {
    const content = `leaked: ${FAKE_SK}`;
    expect(scanContent(content, "dist/bundle.js")).toHaveLength(0);
    expect(scanContent(content, "node_modules/pkg/index.js")).toHaveLength(0);
    expect(scanContent(content, ".next/static/chunk.js")).toHaveLength(0);
    expect(scanContent(content, "out/bundle.js")).toHaveLength(0);
    expect(scanContent(content, "test-results/report.txt")).toHaveLength(0);
  });

  it("should_skip_binary_files_when_extension_is_binary", () => {
    const content = `leaked: ${FAKE_SK}`;
    expect(scanContent(content, "assets/logo.png")).toHaveLength(0);
    expect(scanContent(content, "fonts/icon.woff2")).toHaveLength(0);
    expect(scanContent(content, "docs/spec.pdf")).toHaveLength(0);
  });

  it("should_skip_large_files_when_content_exceeds_1MB", () => {
    const content = "a".repeat(1024 * 1024 + 10) + FAKE_SK;
    expect(scanContent(content, "big/data.txt")).toHaveLength(0);
  });

  it("should_not_self_match_when_scanning_scanner_own_source", () => {
    // 注：jsdom 环境下 import.meta.url 非 file scheme，故用相对路径（vitest 从仓库根运行）
    const content = fs.readFileSync("scripts/check-secrets.mjs", "utf8");
    expect(scanContent(content, "scripts/check-secrets.mjs")).toHaveLength(0);
  });

  it("should_not_self_match_when_scanning_this_test_file", () => {
    const content = fs.readFileSync("scripts/check-secrets.test.mjs", "utf8");
    expect(scanContent(content, "scripts/check-secrets.test.mjs")).toHaveLength(0);
  });

  it("should_detect_multiple_findings_when_multiple_lines_contain_secrets", () => {
    const content = [`const a = "${FAKE_SK}";`, "const b = 1;", `const c = "${FAKE_LTAI}";`].join("\n");
    const findings = scanContent(content, "src/multi.ts");
    expect(findings).toHaveLength(2);
    expect(findings.map((f) => f.line)).toEqual([1, 3]);
  });
});
