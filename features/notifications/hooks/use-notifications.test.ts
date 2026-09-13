/**
 * useNotifications — 单元测试
 * spec: feedback-loop.md 场景 2.1（B1：离线用户打开通知中心能拉取回访通知）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";

vi.mock("@/shared/lib/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}));

import { useNotifications } from "./use-notifications";
import { api } from "@/shared/lib/api";

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe("useNotifications", () => {
  // B1: 挂载时拉取服务端通知，离线期间的回访不丢
  it("should_pull_server_notifications_on_mount", async () => {
    vi.mocked(api.get).mockResolvedValue({
      notifications: [
        {
          id: "srv-1",
          type: "feedback_fixed",
          title: "你反馈的问题已修复",
          body: "你反馈的《X》已在 v0.3.5 中修复，问题是否已解决？",
          read: false,
          created_at: "2026-09-13T01:00:00.000Z",
        },
      ],
      unread_count: 1,
    });

    const { result } = renderHook(() => useNotifications());

    await waitFor(() => {
      expect(result.current.notifications.some((n) => n.id === "srv-1")).toBe(true);
    });
    expect(api.get).toHaveBeenCalledWith("/api/v1/notifications");
    const item = result.current.notifications.find((n) => n.id === "srv-1")!;
    expect(item.type).toBe("feedback_fixed");
    expect(item.read).toBe(false);
  });

  it("should_merge_without_duplicating_locally_known_ids", async () => {
    localStorage.setItem(
      "v2note:notifications",
      JSON.stringify([
        { id: "srv-1", type: "feedback_fixed", title: "t", body: "b", read: true, timestamp: "2026-09-13T01:00:00.000Z" },
      ]),
    );
    vi.mocked(api.get).mockResolvedValue({
      notifications: [
        { id: "srv-1", type: "feedback_fixed", title: "t", body: "b", read: false, created_at: "2026-09-13T01:00:00.000Z" },
        { id: "srv-2", type: "feedback_fixed", title: "t2", body: "b2", read: false, created_at: "2026-09-13T02:00:00.000Z" },
      ],
      unread_count: 1,
    });

    const { result } = renderHook(() => useNotifications());

    await waitFor(() => {
      expect(result.current.notifications).toHaveLength(2);
    });
    // 本地已读状态不被服务端覆盖
    expect(result.current.notifications.find((n) => n.id === "srv-1")!.read).toBe(true);
  });

  it("should_keep_local_notifications_when_pull_fails", async () => {
    localStorage.setItem(
      "v2note:notifications",
      JSON.stringify([
        { id: "local-1", type: "morning_briefing", title: "早报", body: "", read: false, timestamp: "2026-09-13T01:00:00.000Z" },
      ]),
    );
    vi.mocked(api.get).mockRejectedValue(new Error("offline"));

    const { result } = renderHook(() => useNotifications());

    // 拉取失败不影响本地数据
    await act(async () => { await Promise.resolve(); });
    expect(result.current.notifications.some((n) => n.id === "local-1")).toBe(true);
  });

  it("should_accept_feedback_fixed_type_via_window_event", async () => {
    vi.mocked(api.get).mockResolvedValue({ notifications: [], unread_count: 0 });

    const { result } = renderHook(() => useNotifications());

    act(() => {
      window.dispatchEvent(
        new CustomEvent("v2note:notification", {
          detail: { type: "feedback_fixed", title: "你反馈的问题已修复", body: "..." },
        }),
      );
    });

    expect(result.current.notifications[0]?.type).toBe("feedback_fixed");
  });
});
