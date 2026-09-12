/**
 * 时间线知识页（topic）导航单元测试
 *
 * regression: fix-cluster-frontend-removal
 *
 * 验证时间线左侧栏改用知识页（topic）导航（决策A）+ 移除手动主题管理（决策B）：
 * - 侧栏渲染知识页标题，点击后用 wiki_page_id 过滤 listRecords（场景 3.1）
 * - 「全部」不传 wiki_page_id（场景 3.1）
 * - URL ?page=<wikiPageId> 初始化选中（地图节点跳转，决策C）
 * - 不再有「+新主题」按钮、右键不弹出 CRUD 菜单（场景 3.2 / 决策B）
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const listRecordsMock = vi.fn();
const getRecordMock = vi.fn();
vi.mock("@/shared/lib/api/records", () => ({
  listRecords: (...args: unknown[]) => listRecordsMock(...args),
  getRecord: (...args: unknown[]) => getRecordMock(...args),
}));

const fetchTopicsMock = vi.fn();
vi.mock("@/shared/lib/api/topics", () => ({
  fetchTopics: (...args: unknown[]) => fetchTopicsMock(...args),
}));

vi.mock("@/components/layout/pc-layout", () => ({
  PCLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/shared/lib/capture-store", () => ({
  captureStore: {
    listByKind: vi.fn(() => Promise.resolve([])),
    get: vi.fn(() => Promise.resolve(null)),
    update: vi.fn(() => Promise.resolve()),
  },
}));

vi.mock("@/shared/lib/timeline-merge", () => ({
  mergeTimeline: vi.fn((_local: unknown[], server: unknown[]) => server),
}));

vi.mock("@/shared/lib/account-view-filter", () => ({
  filterCapturesByAccountView: vi.fn((items: unknown[]) => items),
}));

vi.mock("@/shared/lib/guest-session", () => ({
  peekGuestBatchId: vi.fn(() => null),
}));

vi.mock("@/shared/lib/auth", () => ({
  getCurrentUser: vi.fn(() => ({ id: "user-1" })),
}));

import TimelinePage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  getRecordMock.mockResolvedValue(null);
  listRecordsMock.mockResolvedValue([]);
  fetchTopicsMock.mockResolvedValue([
    {
      wikiPageId: "page-1",
      title: "供应链管理",
      recordCount: 5,
      activeGoals: [],
      lastActivity: "2026-06-17T00:00:00Z",
      hasActiveGoal: false,
      level: 0,
      parentId: null,
    },
  ]);
  // 默认无 URL query
  window.history.replaceState({}, "", "/timeline");
});

describe("TimelinePage 知识页导航 (regression: fix-cluster-frontend-removal)", () => {
  it("should_render_topic_titles_in_sidebar_when_topics_loaded", async () => {
    render(<TimelinePage />);
    await waitFor(() => {
      expect(screen.getByText("供应链管理")).toBeTruthy();
    });
  });

  it("should_filter_records_by_wiki_page_id_when_topic_clicked", async () => {
    render(<TimelinePage />);
    await waitFor(() => {
      expect(screen.getByText("供应链管理")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("供应链管理"));

    await waitFor(() => {
      const lastCall = listRecordsMock.mock.calls.at(-1)?.[0];
      expect(lastCall).toMatchObject({ wiki_page_id: "page-1" });
    });
  });

  it("should_not_pass_wiki_page_id_when_全部_selected", async () => {
    render(<TimelinePage />);
    await waitFor(() => {
      expect(screen.getByText("供应链管理")).toBeTruthy();
    });

    // 初次加载即为「全部」
    const firstCall = listRecordsMock.mock.calls[0]?.[0];
    expect(firstCall?.wiki_page_id).toBeUndefined();
  });

  it("should_init_selected_page_from_url_query_when_page_param_present", async () => {
    window.history.replaceState({}, "", "/timeline?page=page-1");

    render(<TimelinePage />);

    await waitFor(() => {
      const calledWithPage = listRecordsMock.mock.calls.some(
        (c) => c[0]?.wiki_page_id === "page-1",
      );
      expect(calledWithPage).toBe(true);
    });
  });

  it("should_not_render_new_topic_button_or_context_menu", async () => {
    render(<TimelinePage />);
    await waitFor(() => {
      expect(screen.getByText("供应链管理")).toBeTruthy();
    });

    // 决策B：移除「+新主题」按钮
    expect(screen.queryByText(/新主题/)).toBeNull();

    // 决策B：右键不再弹出重命名/合并/删除菜单
    fireEvent.contextMenu(screen.getByText("供应链管理"));
    expect(screen.queryByText("重命名")).toBeNull();
    expect(screen.queryByText("合并")).toBeNull();
    expect(screen.queryByText("删除")).toBeNull();
  });
});
