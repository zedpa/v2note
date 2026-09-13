/**
 * 反馈状态文案映射 — 单元测试
 * spec: feedback-loop.md 场景 1.1 状态映射表
 */
import { describe, it, expect } from "vitest";
import { feedbackStatusText } from "./feedback-status";

describe("feedbackStatusText", () => {
  it("should_map_received_to_已收到", () => {
    expect(feedbackStatusText("received", null)).toBe("已收到");
  });

  it("should_map_duplicate_to_合并跟踪文案", () => {
    expect(feedbackStatusText("duplicate", null)).toBe("已收到（与已有反馈合并跟踪）");
  });

  it("should_map_fixing_and_reopened_to_处理中", () => {
    expect(feedbackStatusText("fixing", null)).toBe("处理中");
    expect(feedbackStatusText("reopened", null)).toBe("处理中");
  });

  it("should_map_fixed_pending_release_to_已修复待发版", () => {
    expect(feedbackStatusText("fixed_pending_release", null)).toBe("已修复，待发版");
  });

  it("should_map_awaiting_confirm_to_已修复待确认", () => {
    expect(feedbackStatusText("awaiting_confirm", null)).toBe("已修复待确认");
  });

  it("should_map_closed_by_close_reason", () => {
    expect(feedbackStatusText("closed", "user_confirmed")).toBe("已关闭（已确认解决）");
    expect(feedbackStatusText("closed", "timeout")).toBe("已关闭（超时未确认）");
    expect(feedbackStatusText("closed", "wontfix")).toBe("已关闭（经评估暂不处理）");
    expect(feedbackStatusText("closed", "manual")).toBe("已关闭");
    expect(feedbackStatusText("closed", null)).toBe("已关闭");
  });
});
