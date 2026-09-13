/**
 * 反馈抽屉「我的反馈」— 单元测试
 * spec: feedback-loop.md 场景 1.1/1.2/3.1/3.2
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// mock Drawer（vaul 在 jsdom 下有副作用，用简单容器替代）
vi.mock("@/components/ui/drawer", () => ({
  Drawer: ({ open, children }: any) => (open ? <div>{children}</div> : null),
  DrawerContent: ({ children }: any) => <div>{children}</div>,
  DrawerHeader: ({ children }: any) => <div>{children}</div>,
  DrawerTitle: ({ children }: any) => <div>{children}</div>,
  DrawerDescription: ({ children }: any) => <div>{children}</div>,
  DrawerFooter: ({ children }: any) => <div>{children}</div>,
}));

vi.mock("@/shared/lib/api", () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { FeedbackSheet } from "./feedback-sheet";
import { api } from "@/shared/lib/api";

function makeItem(overrides: Record<string, any> = {}) {
  return {
    id: "fb-1",
    title: "[voice] 录音完成后时间线不显示记录",
    description: "录音完成后时间线不显示记录",
    category: "bug",
    status: "received",
    close_reason: null,
    created_at: "2026-09-13T01:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("FeedbackSheet — 我的反馈", () => {
  // 场景 1.2：反馈抽屉内有「我的反馈」入口
  it("should_show_my_feedback_entry_when_opened", () => {
    render(<FeedbackSheet open={true} onOpenChange={() => {}} />);
    expect(screen.getByText("我的反馈")).toBeTruthy();
  });

  // 场景 1.1：列表显示标题、类型、提交时间和状态文案，按时间倒序
  it("should_list_feedback_with_status_text_when_my_feedback_opened", async () => {
    vi.mocked(api.get).mockResolvedValue({
      items: [
        makeItem({ id: "fb-2", title: "[ui] 按钮错位", status: "awaiting_confirm" }),
        makeItem({ id: "fb-1", status: "received" }),
      ],
    });

    render(<FeedbackSheet open={true} onOpenChange={() => {}} />);
    fireEvent.click(screen.getByText("我的反馈"));

    await waitFor(() => {
      expect(screen.getByText("[ui] 按钮错位")).toBeTruthy();
    });
    expect(api.get).toHaveBeenCalledWith("/api/v1/feedback/mine");
    expect(screen.getByText("已修复待确认")).toBeTruthy();
    expect(screen.getByText("已收到")).toBeTruthy();
    // 类型文案（分类与时间渲染在同一行，用正则匹配）
    expect(screen.getAllByText(/Bug \/ 异常/).length).toBeGreaterThan(0);
  });

  // 场景 3.1：待确认条目点击「已解决」
  it("should_call_confirm_api_when_clicking_resolved", async () => {
    vi.mocked(api.get).mockResolvedValue({
      items: [makeItem({ status: "awaiting_confirm" })],
    });
    vi.mocked(api.post).mockResolvedValue({ status: "closed" });

    render(<FeedbackSheet open={true} onOpenChange={() => {}} />);
    fireEvent.click(screen.getByText("我的反馈"));

    await waitFor(() => expect(screen.getByText("已解决")).toBeTruthy());
    fireEvent.click(screen.getByText("已解决"));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith("/api/v1/feedback/fb-1/confirm", {
        resolved: true,
      });
    });
  });

  // 场景 3.2：点击「未解决」可补充说明后提交
  it("should_submit_note_when_clicking_unresolved_with_note", async () => {
    vi.mocked(api.get).mockResolvedValue({
      items: [makeItem({ status: "awaiting_confirm" })],
    });
    vi.mocked(api.post).mockResolvedValue({ status: "reopened" });

    render(<FeedbackSheet open={true} onOpenChange={() => {}} />);
    fireEvent.click(screen.getByText("我的反馈"));

    await waitFor(() => expect(screen.getByText("未解决")).toBeTruthy());
    fireEvent.click(screen.getByText("未解决"));

    // 出现补充说明输入框
    const noteInput = await screen.findByPlaceholderText(/补充说明/);
    fireEvent.change(noteInput, { target: { value: "问题依然存在" } });
    fireEvent.click(screen.getByText("提交"));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith("/api/v1/feedback/fb-1/confirm", {
        resolved: false,
        note: "问题依然存在",
      });
    });
  });

  // 非待确认状态不显示确认按钮
  it("should_not_show_confirm_buttons_when_status_not_awaiting_confirm", async () => {
    vi.mocked(api.get).mockResolvedValue({
      items: [makeItem({ status: "fixing" })],
    });

    render(<FeedbackSheet open={true} onOpenChange={() => {}} />);
    fireEvent.click(screen.getByText("我的反馈"));

    await waitFor(() => expect(screen.getByText("处理中")).toBeTruthy());
    expect(screen.queryByText("已解决")).toBeNull();
    expect(screen.queryByText("未解决")).toBeNull();
  });

  // B2 配套：通知点击直达「我的反馈」列表（initialView=list）
  it("should_open_list_view_directly_when_initialView_is_list", async () => {
    vi.mocked(api.get).mockResolvedValue({
      items: [makeItem({ status: "awaiting_confirm" })],
    });

    render(<FeedbackSheet open={true} onOpenChange={() => {}} initialView="list" />);

    await waitFor(() => {
      expect(screen.getByText("已修复待确认")).toBeTruthy();
    });
    expect(api.get).toHaveBeenCalledWith("/api/v1/feedback/mine");
  });

  // 场景 1.2：提交反馈保持契约（落库即返回 received，感谢提示）
  it("should_show_thanks_toast_when_submit_succeeds", async () => {
    vi.mocked(api.post).mockResolvedValue({ status: "received", message: "感谢反馈！我们已收到并会处理" });
    const { toast } = await import("sonner");

    render(<FeedbackSheet open={true} onOpenChange={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText(/请描述/), {
      target: { value: "录音完成后时间线不显示记录" },
    });
    fireEvent.click(screen.getByRole("button", { name: "提交反馈" }));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("感谢反馈！我们已收到并会处理");
    });
  });
});
