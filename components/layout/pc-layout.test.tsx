/**
 * PCLayout MenuBar 接线单元测试
 *
 * regression: fix-pc-menubar-wiring
 *
 * 验证 PC 顶栏 MenuBar 的 5 个 action 正确接线到对应面板组件，
 * 并且面板互斥（同一时刻仅一个面板打开）。
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";

/* ── mock next/navigation：捕获 router.push ── */
const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  usePathname: () => "/write",
}));

/* ── mock useAuth：始终已登录 ── */
vi.mock("@/features/auth/hooks/use-auth", () => ({
  useAuth: () => ({
    loggedIn: true,
    loading: false,
    login: vi.fn(),
    error: null,
  }),
}));

/* ── mock 四个面板组件：用可识别文本 + 是否渲染表达开关 ──
 * GlobalSearch / ActionPanel 用 isOpen 控制（始终挂载，靠 isOpen 决定可见）
 * ReviewOverlay / SettingsEditor 无 isOpen，靠条件渲染（挂载即可见） */
vi.mock("@/features/search/components/global-search", () => ({
  GlobalSearch: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) =>
    isOpen ? (
      <div data-testid="global-search">
        全局搜索
        <button onClick={onClose}>close-search</button>
      </div>
    ) : null,
}));

vi.mock("@/features/action-panel/components/action-panel", () => ({
  ActionPanel: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) =>
    isOpen ? (
      <div data-testid="action-panel">
        行动面板
        <button onClick={onClose}>close-action</button>
      </div>
    ) : null,
}));

vi.mock("@/features/reviews/components/review-overlay", () => ({
  ReviewOverlay: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="review-overlay">
      回顾界面
      <button onClick={onClose}>close-review</button>
    </div>
  ),
}));

vi.mock("@/features/settings/components/settings-editor", () => ({
  SettingsEditor: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="settings-editor">
      设置界面
      <button onClick={onClose}>close-settings</button>
    </div>
  ),
}));

import { PCLayout } from "./pc-layout";

function renderLayout() {
  return render(
    <PCLayout>
      <div>page-content</div>
    </PCLayout>,
  );
}

/** 通过 aria-label / 文本点击顶栏 action 按钮 */
function clickAction(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
}

describe("PCLayout MenuBar 接线 (regression: fix-pc-menubar-wiring)", () => {
  beforeEach(() => {
    pushMock.mockClear();
  });

  it("should_render_children_and_no_panel_when_idle", () => {
    renderLayout();
    expect(screen.getByText("page-content")).toBeTruthy();
    expect(screen.queryByTestId("global-search")).toBeNull();
    expect(screen.queryByTestId("action-panel")).toBeNull();
    expect(screen.queryByTestId("review-overlay")).toBeNull();
    expect(screen.queryByTestId("settings-editor")).toBeNull();
  });

  it("should_open_global_search_when_click_search", () => {
    renderLayout();
    clickAction("搜索");
    expect(screen.getByTestId("global-search")).toBeTruthy();
  });

  it("should_open_action_panel_when_click_action", () => {
    renderLayout();
    clickAction("行动");
    expect(screen.getByTestId("action-panel")).toBeTruthy();
  });

  it("should_open_review_overlay_when_click_review", () => {
    renderLayout();
    clickAction("回顾");
    expect(screen.getByTestId("review-overlay")).toBeTruthy();
  });

  it("should_open_settings_editor_when_click_settings", () => {
    renderLayout();
    clickAction("设置");
    expect(screen.getByTestId("settings-editor")).toBeTruthy();
  });

  it("should_navigate_to_write_when_click_voice", () => {
    renderLayout();
    clickAction("语音");
    expect(pushMock).toHaveBeenCalledWith("/write");
    // 语音不挂载任何面板
    expect(screen.queryByTestId("global-search")).toBeNull();
  });

  it("should_close_panel_when_onClose_called", () => {
    renderLayout();
    clickAction("回顾");
    expect(screen.getByTestId("review-overlay")).toBeTruthy();
    fireEvent.click(screen.getByText("close-review"));
    expect(screen.queryByTestId("review-overlay")).toBeNull();
  });

  it("should_close_previous_panel_when_open_another_panel", () => {
    renderLayout();
    // 先打开回顾
    clickAction("回顾");
    expect(screen.getByTestId("review-overlay")).toBeTruthy();
    // 再打开设置 → 回顾应关闭（互斥）
    clickAction("设置");
    expect(screen.getByTestId("settings-editor")).toBeTruthy();
    expect(screen.queryByTestId("review-overlay")).toBeNull();
  });

  it("should_only_keep_one_panel_when_switching_search_to_action", () => {
    renderLayout();
    clickAction("搜索");
    expect(screen.getByTestId("global-search")).toBeTruthy();
    clickAction("行动");
    expect(screen.getByTestId("action-panel")).toBeTruthy();
    expect(screen.queryByTestId("global-search")).toBeNull();
  });
});

describe("MenuBar aria-label (regression: fix-pc-menubar-wiring)", () => {
  it("should_have_aria_labels_on_icon_buttons", () => {
    renderLayout();
    // 图标按钮（无文本）必须有 aria-label
    expect(screen.getByRole("button", { name: "搜索" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "语音" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "设置" })).toBeTruthy();
    // 有文本的按钮通过文本可定位
    expect(screen.getByRole("button", { name: "行动" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "回顾" })).toBeTruthy();
  });
});
