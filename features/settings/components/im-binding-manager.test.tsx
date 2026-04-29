/**
 * IM 绑定管理 UI — 单元测试
 * spec: im-gateway.md 场景 1.1 / 1.4
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

// mock fab-notify
vi.mock("@/shared/lib/fab-notify", () => ({
  fabNotify: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

import { IMBindingManager } from "./im-binding-manager";

// mock fetch
const mockFetch = vi.fn();
global.fetch = mockFetch;

// mock localStorage
const mockStorage: Record<string, string> = { accessToken: "test-token" };
vi.stubGlobal("localStorage", {
  getItem: (key: string) => mockStorage[key] ?? null,
  setItem: (key: string, value: string) => { mockStorage[key] = value; },
});

describe("IMBindingManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // 场景 1.1: 展示未绑定状态，可点击绑定
  it("should_show_bind_button_when_no_bindings", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ bindings: [] }),
    });

    render(<IMBindingManager />);

    await waitFor(() => {
      expect(screen.getByText("Telegram")).toBeTruthy();
    });
    expect(screen.getByText("绑定")).toBeTruthy();
  });

  // 场景 1.1: 点击绑定 → 展示绑定码
  it("should_show_binding_code_when_generate_clicked", async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ bindings: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          code: "ABCD1234",
          expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        }),
      });

    render(<IMBindingManager />);

    await waitFor(() => {
      expect(screen.getByText("绑定")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("绑定"));

    await waitFor(() => {
      expect(screen.getByText("ABCD1234")).toBeTruthy();
    });
    // 指引文案
    expect(screen.getByText(/V2NoteBot/)).toBeTruthy();
  });

  // 场景 1.4: 展示已绑定状态，可解除绑定
  it("should_show_bound_platform_with_unbind_button", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        bindings: [
          { platform: "telegram", platformUid: "tg-42", boundAt: "2026-04-29T00:00:00.000Z" },
        ],
      }),
    });

    render(<IMBindingManager />);

    await waitFor(() => {
      expect(screen.getByText("已绑定")).toBeTruthy();
    });
    expect(screen.getByTitle("解除绑定")).toBeTruthy();
  });

  // 边界：生成绑定码失败
  it("should_show_error_when_code_generation_fails", async () => {
    const { fabNotify } = await import("@/shared/lib/fab-notify");

    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ bindings: [] }),
      })
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ error: "该平台已绑定" }),
      });

    render(<IMBindingManager />);

    await waitFor(() => {
      expect(screen.getByText("绑定")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("绑定"));

    await waitFor(() => {
      expect(fabNotify.error).toHaveBeenCalledWith("该平台已绑定");
    });
  });
});
