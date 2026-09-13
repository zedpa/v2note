/**
 * 设置页「意见反馈」入口 — 单元测试
 * spec: feedback-loop.md 场景 1.2 入口约定（入口迁移到设置页）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("@/shared/lib/local-config", () => ({
  getSettings: vi.fn().mockResolvedValue({ theme: "system" }),
  updateSettings: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/shared/lib/notifications", () => ({
  scheduleDailyNotifications: vi.fn(),
  cancelDailyNotifications: vi.fn(),
  requestNotificationPermission: vi.fn(),
}));

vi.mock("@/features/capture/lib/persistent-notification", () => ({
  showQuickCaptureNotification: vi.fn(),
  hideQuickCaptureNotification: vi.fn(),
}));

vi.mock("@/features/capture/lib/floating-capture", () => ({
  startFloatingBubble: vi.fn(),
  stopFloatingBubble: vi.fn(),
  checkOverlayPermission: vi.fn(),
  requestOverlayPermission: vi.fn(),
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "web" },
}));

vi.mock("@/shared/components/swipe-back", () => ({
  SwipeBack: ({ children }: any) => <div>{children}</div>,
}));

vi.mock("@/features/settings/components/im-binding-manager", () => ({
  IMBindingManager: () => <div>im-binding</div>,
}));

// mock FeedbackSheet，用 marker 断言开合状态
vi.mock("@/features/feedback/feedback-sheet", () => ({
  FeedbackSheet: ({ open }: any) => (open ? <div>feedback-sheet-open</div> : null),
}));

import { SettingsEditor } from "./settings-editor";

describe("SettingsEditor — 意见反馈入口", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should_show_feedback_entry_in_settings", async () => {
    render(<SettingsEditor onClose={() => {}} />);
    await waitFor(() => {
      expect(screen.getByText("意见反馈")).toBeTruthy();
    });
  });

  it("should_open_feedback_sheet_when_entry_clicked", async () => {
    render(<SettingsEditor onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText("意见反馈")).toBeTruthy());

    expect(screen.queryByText("feedback-sheet-open")).toBeNull();
    fireEvent.click(screen.getByText("意见反馈"));
    expect(screen.getByText("feedback-sheet-open")).toBeTruthy();
  });
});
