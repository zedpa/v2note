/**
 * feedback repo — 单元测试
 * spec: feedback-loop.md；S2 并发守卫 / S3 补关联级联 / B3 sentry 行隔离
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

let queryMock: ReturnType<typeof vi.fn>;
let queryOneMock: ReturnType<typeof vi.fn>;
let executeMock: ReturnType<typeof vi.fn>;

vi.mock("../pool.js", () => ({
  query: (...args: unknown[]) => (queryMock as any)(...args),
  queryOne: (...args: unknown[]) => (queryOneMock as any)(...args),
  execute: (...args: unknown[]) => (executeMock as any)(...args),
}));

import { updateStatus, linkIssue, advanceFixedPendingRelease, findByUser } from "./feedback.js";

beforeEach(() => {
  queryMock = vi.fn();
  queryOneMock = vi.fn();
  executeMock = vi.fn();
});

describe("updateStatus", () => {
  // S2: 并发守卫 — 仅当仍处于指定状态时才更新
  it("should_include_status_guard_when_onlyIfStatus_given", async () => {
    executeMock.mockResolvedValue(1);

    const ok = await updateStatus("fb-1", "closed", {
      closeReason: "user_confirmed",
      onlyIfStatus: "awaiting_confirm",
    });

    expect(ok).toBe(true);
    const [sql, params] = executeMock.mock.calls[0];
    expect(sql).toContain("status = $7");
    expect(params).toContain("awaiting_confirm");
  });

  it("should_return_false_when_guard_rejects_update", async () => {
    executeMock.mockResolvedValue(0);

    const ok = await updateStatus("fb-1", "closed", {
      closeReason: "user_confirmed",
      onlyIfStatus: "awaiting_confirm",
    });

    expect(ok).toBe(false);
  });
});

describe("linkIssue", () => {
  // S3: 补关联时级联 duplicate 行，否则重复条目的用户收不到回访
  it("should_cascade_issue_to_duplicate_rows", async () => {
    executeMock.mockResolvedValue(1);

    await linkIssue("fb-1", 42);

    expect(executeMock).toHaveBeenCalledTimes(2);
    const [sql2, params2] = executeMock.mock.calls[1];
    expect(sql2).toContain("duplicate_of");
    expect(params2).toEqual(["fb-1", 42]);
  });
});

describe("advanceFixedPendingRelease", () => {
  // B3: sentry 行（user_id 为 null）不进入回访流
  it("should_exclude_sentry_rows_without_user", async () => {
    queryMock.mockResolvedValue([]);

    await advanceFixedPendingRelease("v0.3.5");

    const [sql] = queryMock.mock.calls[0];
    expect(sql).toContain("user_id IS NOT NULL");
  });

  it("should_only_advance_fixed_pending_bugs", async () => {
    queryMock.mockResolvedValue([]);

    await advanceFixedPendingRelease("v0.3.5");

    const [sql] = queryMock.mock.calls[0];
    expect(sql).toContain("fixed_pending_release");
    expect(sql).toContain("'bug'");
  });
});

describe("findByUser", () => {
  // B3: 「我的反馈」天然不含 sentry 行（user_id 不匹配），此处验证查询按 user_id 过滤
  it("should_query_by_user_id_ordered_by_created_desc", async () => {
    queryMock.mockResolvedValue([]);

    await findByUser("u-1");

    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain("user_id = $1");
    expect(params[0]).toBe("u-1");
  });
});
