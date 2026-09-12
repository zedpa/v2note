/**
 * Cluster 前端清理 lint 式回归测试
 *
 * regression: fix-cluster-frontend-removal
 *
 * 旧 Strike→Bond→Cluster 模型已废弃（migration 064 DROP TABLE）。
 * 本测试断言前端应用代码（排除 docs/specs/scripts/gateway/e2e/构建产物）中
 * 不再出现已废弃的 cluster 接口调用与类型，防止回归。
 */

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

// 仓库根目录（本文件位于 shared/lib/api/）
const ROOT = resolve(__dirname, "../../..");

// 需要扫描的前端源码目录
const SCAN_DIRS = ["app", "features", "shared", "components", "types"];

// 排除目录（构建产物 / 缓存 / 非应用代码 / 测试本体）
const EXCLUDE_DIRS = new Set([
  "node_modules",
  ".next",
  "graphify-out",
  "harmony",
  "dist",
  "build",
]);

// 已废弃、禁止再出现的 cluster 字符串
const FORBIDDEN = [
  "cognitive/clusters",
  "fetchClusters",
  "fetchClusterDetail",
  "ClusterSummary",
  "ClusterMember",
  "ClusterDetail",
  "updateCluster",
  "dissolveCluster",
  "top_clusters",
];

/** 剥离 // 行注释与块注释，避免文档注释中的废弃符号名被误判为残留 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (EXCLUDE_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

describe("前端无废弃 cluster 残留 (regression: fix-cluster-frontend-removal)", () => {
  it("should_not_contain_deprecated_cluster_symbols_in_frontend_source", () => {
    const offenders: Array<{ file: string; token: string }> = [];

    for (const d of SCAN_DIRS) {
      const files = collectSourceFiles(join(ROOT, d));
      for (const file of files) {
        // 仅检查可执行代码：剥离注释，避免「记录该清理」的文档注释误报
        const content = stripComments(readFileSync(file, "utf8"));
        for (const token of FORBIDDEN) {
          if (content.includes(token)) {
            offenders.push({ file: file.replace(ROOT, ""), token });
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});
