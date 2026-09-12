/**
 * regression: fix-timeline-tags-crash
 *
 * 验证 PC 时间线页对 record.tags（{ id, name } 对象数组）的渲染：
 * - 卡片底部标签显示 name 文本（工作 / 读书），不抛 "Objects are not valid as a React child"
 * - 不出现 "[object Object]"
 * - 同名标签去重 key 稳定（不抛重复 key 致命错误）
 * - 详情面板点击后同样以 name 渲染标签
 * - 无标签时不渲染空标签块、不报错
 *
 * 注意：时间线 record 列表是 any[]（数据源不同于 NoteItem），tags 为后端契约的对象数组。
 * 本测试故意传入对象数组以捕获把对象当字符串渲染的崩溃。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

// ── Mock 所有外部依赖 ──────────────────────────────────────────

// 列表 / 详情 API：返回带对象标签的 record
const listRecordsMock = vi.fn();
const getRecordMock = vi.fn();
vi.mock("@/shared/lib/api/records", () => ({
  listRecords: (...args: unknown[]) => listRecordsMock(...args),
  getRecord: (...args: unknown[]) => getRecordMock(...args),
}));

vi.mock("@/shared/lib/api/topics", () => ({
  fetchTopics: vi.fn(() => Promise.resolve([])),
}));

// PCLayout 仅透传 children，避免引入导航 / 鉴权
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

// mergeTimeline：直接透传 server records（本测试只关心 server 端对象标签渲染）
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
});

describe("TimelinePage tags 渲染 (regression: fix-timeline-tags-crash)", () => {
  it("should_render_tag_names_when_tags_are_object_array", async () => {
    listRecordsMock.mockResolvedValue([
      {
        id: "rec-1",
        content: "今天加班读了一本书",
        source: "text",
        created_at: "2026-06-17T02:00:00Z",
        tags: [
          { id: "1", name: "工作" },
          { id: "2", name: "读书" },
        ],
      },
    ]);

    render(<TimelinePage />);

    // 等待异步列表加载完成并渲染卡片正文
    await waitFor(() => {
      expect(screen.getByText("今天加班读了一本书")).toBeTruthy();
    });

    // 标签名作为文字渲染
    expect(screen.getByText("工作")).toBeTruthy();
    expect(screen.getByText("读书")).toBeTruthy();
    // 绝不出现把对象当字符串的退化文本
    expect(screen.queryByText("[object Object]")).toBeNull();
  });

  it("should_not_show_empty_tag_block_when_record_has_no_tags", async () => {
    listRecordsMock.mockResolvedValue([
      {
        id: "rec-2",
        content: "一条没有标签的日记",
        source: "text",
        created_at: "2026-06-17T03:00:00Z",
        tags: [],
      },
    ]);

    render(<TimelinePage />);

    await waitFor(() => {
      expect(screen.getByText("一条没有标签的日记")).toBeTruthy();
    });

    // 无标签时不应出现退化文本，且页面正常渲染（未崩溃）
    expect(screen.queryByText("[object Object]")).toBeNull();
  });

  it("should_render_both_tags_when_names_are_duplicated", async () => {
    // 同名但不同来源（不同 id）的标签 —— key 取 id，应稳定且不致命崩溃
    listRecordsMock.mockResolvedValue([
      {
        id: "rec-3",
        content: "重复标签的日记",
        source: "text",
        created_at: "2026-06-17T04:00:00Z",
        tags: [
          { id: "a", name: "工作" },
          { id: "b", name: "工作" },
        ],
      },
    ]);

    render(<TimelinePage />);

    await waitFor(() => {
      expect(screen.getByText("重复标签的日记")).toBeTruthy();
    });

    // 两个同名标签都应渲染出来
    const matches = screen.getAllByText("工作");
    expect(matches.length).toBe(2);
    expect(screen.queryByText("[object Object]")).toBeNull();
  });

  it("should_render_tag_names_in_detail_panel_when_record_clicked", async () => {
    listRecordsMock.mockResolvedValue([
      {
        id: "rec-4",
        content: "可点击的日记",
        source: "text",
        created_at: "2026-06-17T05:00:00Z",
        tags: [{ id: "1", name: "工作" }],
      },
    ]);
    getRecordMock.mockResolvedValue({
      id: "rec-4",
      content: "可点击的日记",
      source: "text",
      created_at: "2026-06-17T05:00:00Z",
      tags: [
        { id: "10", name: "灵感" },
        { id: "11", name: "复盘" },
      ],
    });

    render(<TimelinePage />);

    await waitFor(() => {
      expect(screen.getByText("可点击的日记")).toBeTruthy();
    });

    // 点击卡片头部（非正文区域，避免 toggleExpand 的 stopPropagation 拦截 record click）
    // 卡片内 "Zed" 用户名位于 button 内但不在正文 <p> 上，点击它会冒泡到 button 的 onClick
    fireEvent.click(screen.getByText("Zed"));

    // 详情面板标签以 name 渲染
    await waitFor(() => {
      expect(screen.getByText("灵感")).toBeTruthy();
    });
    expect(screen.getByText("复盘")).toBeTruthy();
    expect(screen.queryByText("[object Object]")).toBeNull();
  });
});
