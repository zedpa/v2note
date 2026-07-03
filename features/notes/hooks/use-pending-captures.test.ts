/**
 * regression: fix-timeline-capture-placeholder
 *
 * usePendingCaptures — 时间线本地「同步中」占位条目的读取 / 轮询 / 重试 / 删除。
 * jsdom 下 IndexedDB 不可用，故完全 mock captureStore。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { CaptureRecord } from "@/shared/lib/capture-store";

const listByKind = vi.fn();
const retryCapture = vi.fn();
const deleteOne = vi.fn();

vi.mock("@/shared/lib/capture-store", () => ({
  captureStore: {
    listByKind: (...args: unknown[]) => listByKind(...args),
    retryCapture: (...args: unknown[]) => retryCapture(...args),
    delete: (...args: unknown[]) => deleteOne(...args),
  },
}));

const getCurrentUser = vi.fn();
vi.mock("@/shared/lib/auth", () => ({
  getCurrentUser: (...args: unknown[]) => getCurrentUser(...args),
}));

import { usePendingCaptures } from "./use-pending-captures";

function rec(over: Partial<CaptureRecord> = {}): CaptureRecord {
  return {
    localId: "l1",
    serverId: null,
    kind: "diary",
    text: "本地内容",
    audioLocalId: null,
    sourceContext: "fab",
    forceCommand: false,
    notebook: null,
    createdAt: "2026-07-03T02:00:00.000Z",
    userId: null,
    syncStatus: "syncing",
    lastError: null,
    retryCount: 0,
    syncingAt: null,
    guestBatchId: null,
    ...over,
  };
}

describe("regression: fix-timeline-capture-placeholder — usePendingCaptures", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listByKind.mockResolvedValue([]);
    retryCapture.mockResolvedValue(undefined);
    deleteOne.mockResolvedValue(undefined);
    getCurrentUser.mockReturnValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // 场景 1.1: 挂载时读取 diary 且未同步的条目
  it("should_load_unsynced_diary_captures_when_mounted", async () => {
    listByKind.mockResolvedValue([rec({ localId: "a", text: "捕获A" })]);
    const { result } = renderHook(() => usePendingCaptures());
    await waitFor(() => expect(result.current.pending.length).toBe(1));
    expect(listByKind).toHaveBeenCalledWith("diary", expect.any(Number));
    expect(result.current.pending[0].text).toBe("捕获A");
  });

  // 边界（Phase3 审查）: 账号隔离——上一账号的未同步条目不得展示给当前账号
  it("should_hide_other_users_captures_when_current_user_differs", async () => {
    getCurrentUser.mockReturnValue({ id: "user-a" });
    listByKind.mockResolvedValue([
      rec({ localId: "mine", userId: "user-a", text: "我的" }),
      rec({ localId: "guest", userId: null, text: "游客待归属" }),
      rec({ localId: "theirs", userId: "user-b", text: "别人的日记" }),
    ]);
    const { result } = renderHook(() => usePendingCaptures());
    await waitFor(() => expect(result.current.pending.length).toBe(2));
    const ids = result.current.pending.map((r) => r.localId);
    expect(ids).toContain("mine");
    expect(ids).toContain("guest");
    expect(ids).not.toContain("theirs");
  });

  // 边界: synced 条目被过滤掉
  it("should_exclude_synced_captures_when_loading", async () => {
    listByKind.mockResolvedValue([
      rec({ localId: "a", syncStatus: "syncing" }),
      rec({ localId: "b", syncStatus: "synced" }),
      rec({ localId: "c", syncStatus: "captured" }),
      rec({ localId: "d", syncStatus: "failed" }),
    ]);
    const { result } = renderHook(() => usePendingCaptures());
    await waitFor(() => expect(result.current.pending.length).toBe(3));
    expect(result.current.pending.map((r) => r.localId)).not.toContain("b");
  });

  // 边界: 多条 pending 按 createdAt 倒序
  it("should_sort_pending_by_created_at_desc", async () => {
    listByKind.mockResolvedValue([
      rec({ localId: "old", createdAt: "2026-07-03T01:00:00.000Z" }),
      rec({ localId: "new", createdAt: "2026-07-03T05:00:00.000Z" }),
      rec({ localId: "mid", createdAt: "2026-07-03T03:00:00.000Z" }),
    ]);
    const { result } = renderHook(() => usePendingCaptures());
    await waitFor(() => expect(result.current.pending.length).toBe(3));
    expect(result.current.pending.map((r) => r.localId)).toEqual(["new", "mid", "old"]);
  });

  // 边界: pending 为空时不轮询
  it("should_not_poll_when_no_pending", async () => {
    listByKind.mockResolvedValue([]);
    vi.useFakeTimers();
    renderHook(() => usePendingCaptures());
    // 冲刷挂载时的 refresh
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const callsAfterMount = listByKind.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(listByKind.mock.calls.length).toBe(callsAfterMount);
  });

  // 场景 1.2: 存在 pending 时每 3s 轮询
  it("should_poll_every_3s_when_pending_exists", async () => {
    listByKind.mockResolvedValue([rec({ localId: "a" })]);
    vi.useFakeTimers();
    renderHook(() => usePendingCaptures());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const callsAfterMount = listByKind.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(listByKind.mock.calls.length).toBeGreaterThan(callsAfterMount);
  });

  // 场景 1.1: capture:created 事件触发刷新
  it("should_refresh_when_capture_created_event_fires", async () => {
    listByKind.mockResolvedValue([]);
    renderHook(() => usePendingCaptures());
    await waitFor(() => expect(listByKind).toHaveBeenCalledTimes(1));
    listByKind.mockResolvedValue([rec({ localId: "new" })]);
    await act(async () => {
      window.dispatchEvent(new Event("capture:created"));
    });
    await waitFor(() => expect(listByKind.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  // 场景 2.1: 重试调用 captureStore.retryCapture 并刷新
  it("should_call_retryCapture_and_refresh_when_retry", async () => {
    listByKind.mockResolvedValue([rec({ localId: "a", syncStatus: "failed", retryCount: 5 })]);
    const { result } = renderHook(() => usePendingCaptures());
    await waitFor(() => expect(result.current.pending.length).toBe(1));
    await act(async () => {
      await result.current.retry("a");
    });
    expect(retryCapture).toHaveBeenCalledWith("a");
  });

  // 场景 2.1: 删除调用 captureStore.delete 并刷新
  it("should_call_delete_and_refresh_when_remove", async () => {
    listByKind.mockResolvedValue([rec({ localId: "a", syncStatus: "failed", retryCount: 5 })]);
    const { result } = renderHook(() => usePendingCaptures());
    await waitFor(() => expect(result.current.pending.length).toBe(1));
    await act(async () => {
      await result.current.remove("a");
    });
    expect(deleteOne).toHaveBeenCalledWith("a");
  });

  // 健壮性: captureStore 抛错时视为无 pending，不崩溃
  it("should_treat_as_empty_when_store_throws", async () => {
    listByKind.mockRejectedValue(new Error("IndexedDB unavailable"));
    const { result } = renderHook(() => usePendingCaptures());
    await waitFor(() => expect(listByKind).toHaveBeenCalled());
    expect(result.current.pending).toEqual([]);
  });
});
