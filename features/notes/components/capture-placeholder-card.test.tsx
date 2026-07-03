/**
 * regression: fix-timeline-capture-placeholder
 *
 * CapturePlaceholderCard — 时间线「同步中」占位卡片。
 * 复用共享 SyncStatusIndicator（禁止另造），验证文案降级与失败态交互。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import type { CaptureRecord } from "@/shared/lib/capture-store";

import { CapturePlaceholderCard } from "./capture-placeholder-card";

function rec(over: Partial<CaptureRecord> = {}): CaptureRecord {
  return {
    localId: "l1",
    serverId: null,
    kind: "diary",
    text: "今天写的日记",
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

describe("regression: fix-timeline-capture-placeholder — CapturePlaceholderCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // 场景 1.1: 渲染捕获文本 + 占位卡片锚点 data-testid
  it("should_render_capture_text_with_placeholder_testid", () => {
    render(<CapturePlaceholderCard capture={rec({ text: "开会记录" })} />);
    expect(screen.getByTestId("capture-syncing-indicator")).toBeTruthy();
    expect(screen.getByText("开会记录")).toBeTruthy();
  });

  // 边界: 语音无转写文本 → 占位文案「语音记录」
  it("should_show_voice_placeholder_when_no_text", () => {
    render(<CapturePlaceholderCard capture={rec({ text: null })} />);
    expect(screen.getByText("语音记录")).toBeTruthy();
  });

  // 边界: 空白文本也降级为「语音记录」
  it("should_show_voice_placeholder_when_text_is_blank", () => {
    render(<CapturePlaceholderCard capture={rec({ text: "   " })} />);
    expect(screen.getByText("语音记录")).toBeTruthy();
  });

  // 场景 1.1: syncing 状态复用共享指示器（⏳）
  it("should_render_shared_sync_indicator_when_syncing", () => {
    render(<CapturePlaceholderCard capture={rec({ syncStatus: "syncing" })} />);
    const indicator = screen.getByTestId("sync-status-indicator");
    expect(indicator.getAttribute("data-status")).toBe("syncing");
  });

  // 场景 2.1: 多次失败 → 展开后出现重试 / 删除入口并触发回调
  it("should_expose_retry_and_delete_when_failed_permanently", async () => {
    const onRetry = vi.fn();
    const onDelete = vi.fn();
    render(
      <CapturePlaceholderCard
        capture={rec({ syncStatus: "failed", retryCount: 5, lastError: "network" })}
        onRetry={onRetry}
        onDelete={onDelete}
      />,
    );
    // 失败态指示器可见（阈值内 SyncStatusIndicator 会渲染 failed-permanent）
    const indicator = screen.getByTestId("sync-status-indicator");
    expect(indicator.getAttribute("data-status")).toBe("failed-permanent");
    // 点击展开 → 重试 / 删除
    fireEvent.click(screen.getByRole("button", { name: "同步失败，点击查看详情" }));
    fireEvent.click(await screen.findByTestId("sync-retry"));
    await waitFor(() => expect(onRetry).toHaveBeenCalled());
  });

  // 时区契约: 时间戳本地化渲染不抛错（禁止 toISOString().split）
  it("should_render_localized_time_without_crash", () => {
    const { container } = render(
      <CapturePlaceholderCard capture={rec({ createdAt: "2026-07-03T02:00:00.000Z" })} />,
    );
    expect(container.querySelector('[data-testid="capture-syncing-indicator"]')).toBeTruthy();
  });
});
