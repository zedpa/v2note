/**
 * knowledge-lifecycle no-op 契约守护
 *
 * regression: fix-tech-debt-cleanup 根因 D
 * strike 表已在 migration 064 DROP，knowledge-lifecycle 各函数有意保留签名改为 no-op
 * （实现文件头注释明记）。旧 strike 行为测试已随表废弃移除，此处仅保留最小
 * no-op 契约守护（返回空、无写操作），防止有人误恢复旧行为。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mocks ─────────────────────────────────────────────────────────────

const mockQuery = vi.fn().mockResolvedValue([]);
const mockExecute = vi.fn().mockResolvedValue(0);

vi.mock("../db/pool.js", () => ({
  query: (...args: any[]) => mockQuery(...args),
  queryOne: vi.fn().mockResolvedValue(null),
  execute: (...args: any[]) => mockExecute(...args),
}));

// ── Import after mocks ────────────────────────────────────────────────

const { scanExpiredFacts, getSupersedAlerts, undoSupersede } = await import("./knowledge-lifecycle.js");

// ── Tests ─────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
});

describe("knowledge-lifecycle no-op 契约 (regression: fix-tech-debt-cleanup)", () => {
  it("should_return_empty_array_when_scanning_expired_facts", async () => {
    const expired = await scanExpiredFacts("user-1");

    expect(expired).toEqual([]);
    // no-op：不触库
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("should_return_empty_array_when_getting_supersede_alerts", async () => {
    const alerts = await getSupersedAlerts("user-1");

    expect(alerts).toEqual([]);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("should_do_nothing_when_undoing_supersede", async () => {
    await expect(undoSupersede("s-old")).resolves.toBeUndefined();

    // no-op：无任何写操作
    expect(mockExecute).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
  });
});
