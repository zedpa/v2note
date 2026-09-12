/**
 * notification repository 测试
 *
 * regression: fix-todo-device-id-residual
 * 验证 notification 持久化不再依赖 device_id（INSERT 不写 device_id 列，
 * 去重/查询以 user_id 为键），避免 device_id NOT NULL / 外键导致通知无法落库。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockQuery = vi.fn().mockResolvedValue([]);
const mockQueryOne = vi.fn().mockResolvedValue(null);
const mockExecute = vi.fn().mockResolvedValue(undefined);

vi.mock("../pool.js", () => ({
  query: (...args: any[]) => mockQuery(...args),
  queryOne: (...args: any[]) => mockQueryOne(...args),
  execute: (...args: any[]) => mockExecute(...args),
}));

const notificationRepo = await import("./notification.js");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("regression: fix-todo-device-id-residual", () => {
  it("should_insert_notification_without_device_id_column", async () => {
    mockQueryOne.mockResolvedValueOnce({ id: "n-1", user_id: "user-1", type: "ai_proactive" });

    await notificationRepo.create({
      userId: "user-1",
      type: "ai_proactive",
      title: "标题",
      body: "正文",
    });

    expect(mockQueryOne).toHaveBeenCalledTimes(1);
    const [sql, params] = mockQueryOne.mock.calls[0];
    // INSERT 语句不应再出现 device_id 列
    expect(sql).not.toMatch(/device_id/);
    expect(sql).toMatch(/INSERT INTO notification/);
    // 参数中应包含 user_id，且不再有 device_id 占位
    expect(params).toContain("user-1");
    expect(params).toContain("ai_proactive");
  });

  it("should_persist_notification_when_only_user_id_provided", async () => {
    mockQueryOne.mockResolvedValueOnce({ id: "n-2", user_id: "user-2", type: "proactive.todo_nudge" });

    const result = await notificationRepo.create({
      userId: "user-2",
      type: "proactive.todo_nudge",
      title: "待办提醒",
      body: "该处理了",
    });

    expect(result.id).toBe("n-2");
  });

  it("should_dedup_today_notification_by_user_id", async () => {
    mockQueryOne.mockResolvedValueOnce({ cnt: "1" });

    const exists = await notificationRepo.hasTodayNotification("proactive.morning_briefing", "user-1");

    expect(exists).toBe(true);
    const [sql, params] = mockQueryOne.mock.calls[0];
    expect(sql).toMatch(/user_id = \$1/);
    expect(params[0]).toBe("user-1");
  });
});
