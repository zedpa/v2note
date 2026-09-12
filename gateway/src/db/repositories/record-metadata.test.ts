/**
 * record repository — metadata JSONB 合并测试
 * regression: fix-record-metadata-column
 *
 * 背景：record 表曾缺失 metadata 列（migration 076 补齐）。
 * 本测试锚定 mergeMetadata 的 SQL 契约：必须是 JSONB 合并（COALESCE ... || ...）
 * 而非整列覆盖，确保多次 merge 不丢失已有 key。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../pool.js", () => ({
  query: vi.fn(),
  queryOne: vi.fn(),
  execute: vi.fn(),
}));

import { mergeMetadata } from "./record.js";
import { execute } from "../pool.js";

describe("record repository — metadata (regression: fix-record-metadata-column)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should_use_jsonb_merge_sql_when_merging_metadata", async () => {
    vi.mocked(execute).mockResolvedValue(1);

    await mergeMetadata("rec-1", { target_path: "React/并发渲染" });

    const sql = vi.mocked(execute).mock.calls[0][0];
    // 合并语义：保留已有 metadata（COALESCE 兜底 '{}'），再用 || 叠加 patch
    expect(sql).toContain("COALESCE(metadata, '{}'::jsonb)");
    expect(sql).toContain("||");
    expect(sql).toContain("$1::jsonb");
    // 必须是 UPDATE 单行（按 id 定位），不是整表覆盖
    expect(sql).toContain("UPDATE record SET metadata");
    expect(sql).toContain("WHERE id = $2");
    expect(sql).toContain("updated_at = now()");
  });

  it("should_pass_recordId_and_serialized_patch_as_params_when_merging", async () => {
    vi.mocked(execute).mockResolvedValue(1);

    const patch = { pre_extract: { date: "2026-06-24", amount: 3000 } };
    await mergeMetadata("rec-42", patch);

    const params = vi.mocked(execute).mock.calls[0][1]!;
    // $1 = 序列化后的 JSON patch
    expect(params[0]).toBe(JSON.stringify(patch));
    // $2 = recordId
    expect(params[1]).toBe("rec-42");
  });

  it("should_not_overwrite_existing_keys_semantically_when_merged_multiple_times", async () => {
    vi.mocked(execute).mockResolvedValue(1);

    // 第一次写 target_path，第二次写 classified_path —— 两次都走 || 合并
    await mergeMetadata("rec-7", { target_path: "A" });
    await mergeMetadata("rec-7", { classified_path: "B" });

    const sql1 = vi.mocked(execute).mock.calls[0][0];
    const sql2 = vi.mocked(execute).mock.calls[1][0];
    // 两次调用 SQL 一致，且均使用合并语义（不会覆盖前一次写入的 key）
    expect(sql1).toBe(sql2);
    expect(sql1).toContain("COALESCE(metadata, '{}'::jsonb) || $1::jsonb");

    // 参数分别只携带各自的 patch + 同一 recordId
    expect(vi.mocked(execute).mock.calls[0][1]).toEqual([
      JSON.stringify({ target_path: "A" }),
      "rec-7",
    ]);
    expect(vi.mocked(execute).mock.calls[1][1]).toEqual([
      JSON.stringify({ classified_path: "B" }),
      "rec-7",
    ]);
  });

  it("should_serialize_empty_patch_as_empty_object_when_patch_has_no_keys", async () => {
    vi.mocked(execute).mockResolvedValue(1);

    await mergeMetadata("rec-empty", {});

    const params = vi.mocked(execute).mock.calls[0][1]!;
    expect(params[0]).toBe("{}");
    expect(params[1]).toBe("rec-empty");
  });
});
