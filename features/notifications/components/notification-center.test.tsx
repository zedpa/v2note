/**
 * NotificationCenter — 单元测试
 * spec: feedback-loop.md 场景 2.1（B2：feedback_fixed 类型渲染 + 点击跳「我的反馈」）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/shared/lib/api", () => ({
  api: { get: vi.fn().mockResolvedValue({ notifications: [], unread_count: 0 }), post: vi.fn(), patch: vi.fn() },
}));

import { NotificationCenter } from "./notification-center";

function seed(items: any[]) {
  localStorage.setItem("v2note:notifications", JSON.stringify(items));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe("NotificationCenter", () => {
  // B2: feedback_fixed 类型不崩溃，显示标题与正文
  it("should_render_feedback_fixed_notification_without_crash", () => {
    seed([
      {
        id: "n-1",
        type: "feedback_fixed",
        title: "你反馈的问题已修复",
        body: "你反馈的《录音不显示》已在 v0.3.5 中修复，问题是否已解决？",
        read: false,
        timestamp: "2026-09-13T01:00:00.000Z",
      },
    ]);

    render(<NotificationCenter onClose={() => {}} />);

    expect(screen.getByText("你反馈的问题已修复")).toBeTruthy();
    expect(screen.getByText(/已在 v0.3.5 中修复/)).toBeTruthy();
  });

  // B2 加固：未知 type 降级渲染而非白屏
  it("should_render_fallback_for_unknown_type_without_crash", () => {
    seed([
      {
        id: "n-x",
        type: "some_future_type",
        title: "未来类型的通知",
        body: "body",
        read: false,
        timestamp: "2026-09-13T01:00:00.000Z",
      },
    ]);

    render(<NotificationCenter onClose={() => {}} />);

    expect(screen.getByText("未来类型的通知")).toBeTruthy();
  });

  // B2: 点击反馈回访通知 → onNavigate("feedback_fixed")（跳「我的反馈」）
  it("should_call_onNavigate_with_feedback_fixed_when_clicked", () => {
    seed([
      {
        id: "n-1",
        type: "feedback_fixed",
        title: "你反馈的问题已修复",
        body: "...",
        read: false,
        timestamp: "2026-09-13T01:00:00.000Z",
      },
    ]);
    const onNavigate = vi.fn();

    render(<NotificationCenter onClose={() => {}} onNavigate={onNavigate} />);
    fireEvent.click(screen.getByText("你反馈的问题已修复"));

    expect(onNavigate).toHaveBeenCalledWith("feedback_fixed");
  });
});
