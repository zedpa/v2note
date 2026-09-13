/**
 * Triage 去重 DB 化 — 单元测试
 * spec: feedback-loop.md 场景 1.3 + 备注「内存去重缓存改为全局 DB 查询，修复 number=0 占位缺陷」
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../memory/embeddings.js", () => ({
  getEmbedding: vi.fn(),
  cosineSimilarity: vi.fn(),
}));

vi.mock("../db/repositories/feedback.js", () => ({
  findSimilarByEmbedding: vi.fn(),
}));

import { checkDuplicate } from "./triage.js";
import { getEmbedding } from "../memory/embeddings.js";
import { findSimilarByEmbedding } from "../db/repositories/feedback.js";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("checkDuplicate (DB-based global dedup)", () => {
  // 场景 1.3：全局范围比对（不限当前用户），命中即重复
  it("should_detect_duplicate_when_db_has_similar_recent_feedback", async () => {
    vi.mocked(getEmbedding).mockResolvedValue([0.1, 0.2]);
    vi.mocked(findSimilarByEmbedding).mockResolvedValue({
      id: "fb-original",
      github_issue: 42,
      similarity: 0.93,
    } as any);

    const result = await checkDuplicate("[voice] 录音完成后时间线不显示记录");

    expect(result.isDuplicate).toBe(true);
    expect(result.similarIssue).toBe(42);
    expect(result.similarFeedbackId).toBe("fb-original");
    // 返回 embedding 供调用方落库（后续反馈可与本条比对）
    expect(result.embedding).toEqual([0.1, 0.2]);
  });

  it("should_not_detect_duplicate_when_similarity_below_threshold", async () => {
    vi.mocked(getEmbedding).mockResolvedValue([0.1, 0.2]);
    vi.mocked(findSimilarByEmbedding).mockResolvedValue({
      id: "fb-other",
      github_issue: 7,
      similarity: 0.5,
    } as any);

    const result = await checkDuplicate("全新的问题描述");

    expect(result.isDuplicate).toBe(false);
    expect(result.similarFeedbackId).toBeUndefined();
  });

  it("should_not_detect_duplicate_when_no_recent_feedback", async () => {
    vi.mocked(getEmbedding).mockResolvedValue([0.1, 0.2]);
    vi.mocked(findSimilarByEmbedding).mockResolvedValue(null);

    const result = await checkDuplicate("全新的问题描述");

    expect(result.isDuplicate).toBe(false);
    expect(result.embedding).toEqual([0.1, 0.2]);
  });

  // 边界：去重服务（嵌入）不可用 → 跳过去重直接创建，不阻塞提交
  it("should_skip_dedup_when_embedding_service_unavailable", async () => {
    vi.mocked(getEmbedding).mockRejectedValue(new Error("DASHSCOPE_API_KEY not set"));

    const result = await checkDuplicate("任何标题");

    expect(result.isDuplicate).toBe(false);
    expect(result.embedding).toBeNull();
    expect(findSimilarByEmbedding).not.toHaveBeenCalled();
  });

  // 边界：DB 查询失败 → 不阻塞提交
  it("should_skip_dedup_when_db_query_fails", async () => {
    vi.mocked(getEmbedding).mockResolvedValue([0.1, 0.2]);
    vi.mocked(findSimilarByEmbedding).mockRejectedValue(new Error("db down"));

    const result = await checkDuplicate("任何标题");

    expect(result.isDuplicate).toBe(false);
  });

  // 场景 1.3：去重不依赖进程内存 — 连续两次不同标题互不污染（无内存缓存副作用）
  it("should_not_carry_state_between_calls", async () => {
    vi.mocked(getEmbedding).mockResolvedValue([0.1]);
    vi.mocked(findSimilarByEmbedding).mockResolvedValue(null);

    await checkDuplicate("标题 A");
    const second = await checkDuplicate("标题 B");

    expect(second.isDuplicate).toBe(false);
    // 每次都查 DB（而非命中内存缓存）
    expect(findSimilarByEmbedding).toHaveBeenCalledTimes(2);
  });
});
