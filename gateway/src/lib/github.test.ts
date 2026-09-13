/**
 * github.ts — 单元测试
 * spec: feedback-loop.md 边界「GitHub API 不可用不阻塞」；B4 风格对齐（addIssueComment 不抛出）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { addIssueComment, closeIssue, reopenIssue } from "./github.js";

const fetchMock = vi.fn();
globalThis.fetch = fetchMock as any;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.GITHUB_TOKEN = "test-token";
});

afterEach(() => {
  delete process.env.GITHUB_TOKEN;
});

describe("addIssueComment", () => {
  it("should_not_throw_when_fetch_rejects", async () => {
    fetchMock.mockRejectedValue(new Error("network reset"));

    await expect(addIssueComment(42, "comment")).resolves.toBeUndefined();
  });

  it("should_not_throw_when_response_not_ok", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 502, text: async () => "bad gateway" });

    await expect(addIssueComment(42, "comment")).resolves.toBeUndefined();
  });

  it("should_noop_when_token_missing", async () => {
    delete process.env.GITHUB_TOKEN;

    await addIssueComment(42, "comment");

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("closeIssue / reopenIssue", () => {
  it("should_patch_state_closed_when_closing", async () => {
    fetchMock.mockResolvedValue({ ok: true });

    await closeIssue(42);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/issues/42");
    expect(JSON.parse(init.body)).toEqual({ state: "closed" });
  });

  it("should_patch_state_open_when_reopening", async () => {
    fetchMock.mockResolvedValue({ ok: true });

    await reopenIssue(42);

    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ state: "open" });
  });

  it("should_noop_when_token_missing", async () => {
    delete process.env.GITHUB_TOKEN;

    await closeIssue(42);
    await reopenIssue(42);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("should_not_throw_when_fetch_rejects", async () => {
    fetchMock.mockRejectedValue(new Error("network reset"));

    await expect(closeIssue(42)).resolves.toBeUndefined();
    await expect(reopenIssue(42)).resolves.toBeUndefined();
  });
});
