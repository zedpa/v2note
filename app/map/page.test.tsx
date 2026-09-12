/**
 * 认知地图页单元测试
 *
 * regression: fix-cluster-frontend-removal
 *
 * 验证地图页已彻底改用知识页（topic）数据源，不再依赖废弃的 cluster 接口：
 * - 有 topics 时渲染知识页节点（场景 1.1）
 * - 无 topics 时显示友好空状态、不白屏（场景 4.1）
 * - 点击节点跳转时间线并过滤该知识页（决策C / 场景 1.3）
 * - 不再出现旧的「暂无聚类数据」文案
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

/* ── mock next/navigation：捕获 router.push ── */
const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));

/* ── mock 知识页数据源 ── */
const fetchTopicsMock = vi.fn();
vi.mock("@/shared/lib/api/topics", () => ({
  fetchTopics: (...args: unknown[]) => fetchTopicsMock(...args),
}));

/* ── PCLayout 仅透传 children ── */
vi.mock("@/components/layout/pc-layout", () => ({
  PCLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

/* ── 等高线视图：仅占位，避免引入 wiki-heatmap 网络逻辑 ── */
vi.mock("@/features/workspace/components/knowledge-contour-map", () => ({
  KnowledgeContourMap: () => <div data-testid="contour-map">等高线</div>,
}));

import MapPage from "./page";

function makeTopic(over: Partial<Record<string, unknown>> = {}) {
  return {
    wikiPageId: "page-1",
    title: "供应链管理",
    recordCount: 7,
    activeGoals: [],
    lastActivity: "2026-06-17T00:00:00Z",
    hasActiveGoal: false,
    level: 0,
    parentId: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("MapPage 知识页数据源 (regression: fix-cluster-frontend-removal)", () => {
  it("should_render_topic_nodes_when_topics_exist", async () => {
    fetchTopicsMock.mockResolvedValue([
      makeTopic({ wikiPageId: "page-1", title: "供应链管理", recordCount: 7 }),
      makeTopic({ wikiPageId: "page-2", title: "读书笔记", recordCount: 3 }),
    ]);

    render(<MapPage />);

    await waitFor(() => {
      expect(screen.getByText("供应链管理")).toBeTruthy();
    });
    expect(screen.getByText("读书笔记")).toBeTruthy();
    // 不再出现旧聚类空状态文案
    expect(screen.queryByText("暂无聚类数据")).toBeNull();
  });

  it("should_show_friendly_empty_state_when_no_topics", async () => {
    fetchTopicsMock.mockResolvedValue([]);

    render(<MapPage />);

    await waitFor(() => {
      expect(screen.getByText(/还没有知识页/)).toBeTruthy();
    });
    // 旧文案不再出现
    expect(screen.queryByText("暂无聚类数据")).toBeNull();
  });

  it("should_navigate_to_timeline_with_page_filter_when_node_double_clicked", async () => {
    fetchTopicsMock.mockResolvedValue([
      makeTopic({ wikiPageId: "page-42", title: "供应链管理", recordCount: 7 }),
    ]);

    render(<MapPage />);

    await waitFor(() => {
      expect(screen.getByText("供应链管理")).toBeTruthy();
    });

    // 决策C：双击节点 → 跳转时间线并过滤该知识页
    fireEvent.doubleClick(screen.getByText("供应链管理"));
    expect(pushMock).toHaveBeenCalledWith("/timeline?page=page-42");
  });

  it("should_not_crash_when_fetchTopics_rejects", async () => {
    fetchTopicsMock.mockRejectedValue(new Error("network"));

    render(<MapPage />);

    // 降级到空状态而非白屏/抛错
    await waitFor(() => {
      expect(screen.getByText(/还没有知识页/)).toBeTruthy();
    });
  });
});
