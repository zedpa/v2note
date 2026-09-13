/**
 * 反馈超时自动关闭任务 — 单元测试
 * spec: feedback-loop.md 场景 3.3 + 边界「以 status_at 起算 14 天」
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

let queryMock: ReturnType<typeof vi.fn>;
vi.mock("../db/pool.js", () => ({
  query: (...args: unknown[]) => (queryMock as any)(...args),
}));

vi.mock("../lib/github.js", () => ({
  addIssueComment: vi.fn(),
}));

import { closeTimedOutFeedback } from "./feedback-auto-close.js";
import { addIssueComment } from "../lib/github.js";

beforeEach(() => {
  queryMock = vi.fn();
  vi.clearAllMocks();
});

describe("closeTimedOutFeedback", () => {
  // 场景 3.3
  it("should_close_awaiting_confirm_feedback_older_than_14_days", async () => {
    queryMock.mockResolvedValue([{ id: "fb-1", github_issue: 42 }]);

    const result = await closeTimedOutFeedback();

    expect(result.closed).toBe(1);
    const [sql, params] = queryMock.mock.calls[0];
    // 只关 awaiting_confirm 且 status_at 超过 14 天的
    expect(sql).toContain("awaiting_confirm");
    expect(sql).toContain("status_at");
    expect(params).toEqual([14]);
  });

  it("should_append_timeout_comment_to_linked_issue", async () => {
    queryMock.mockResolvedValue([{ id: "fb-1", github_issue: 42 }]);

    await closeTimedOutFeedback();

    expect(addIssueComment).toHaveBeenCalledWith(42, expect.stringContaining("超时未确认"));
  });

  it("should_skip_github_comment_when_issue_not_linked", async () => {
    queryMock.mockResolvedValue([{ id: "fb-2", github_issue: null }]);

    await closeTimedOutFeedback();

    expect(addIssueComment).not.toHaveBeenCalled();
  });

  it("should_return_zero_when_nothing_timed_out", async () => {
    queryMock.mockResolvedValue([]);

    const result = await closeTimedOutFeedback();

    expect(result.closed).toBe(0);
  });
});
