/**
 * nudge-toast notification.push 分发 — 单元测试
 * spec: feedback-loop.md 场景 2.1（B1：WS 实时推送 → 通知中心事件）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import React from "react";

let messageHandler: ((msg: any) => void) | null = null;

vi.mock("@/features/chat/lib/gateway-client", () => ({
  getGatewayClient: () => ({
    onMessage: (h: (msg: any) => void) => {
      messageHandler = h;
      return () => { messageHandler = null; };
    },
  }),
}));

vi.mock("@/shared/lib/fab-notify", () => ({
  fabNotify: { info: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

import { useProactiveNudge } from "./nudge-toast";
import { fabNotify } from "@/shared/lib/fab-notify";

beforeEach(() => {
  vi.clearAllMocks();
  messageHandler = null;
  localStorage.clear();
});

describe("useProactiveNudge — notification.push", () => {
  it("should_dispatch_v2note_notification_event_when_push_received", () => {
    const listener = vi.fn();
    window.addEventListener("v2note:notification", listener);

    renderHook(() => useProactiveNudge());
    messageHandler?.({
      type: "notification.push",
      payload: { type: "feedback_fixed", title: "你反馈的问题已修复", body: "..." },
    });

    expect(listener).toHaveBeenCalledTimes(1);
    const detail = (listener.mock.calls[0][0] as CustomEvent).detail;
    expect(detail).toMatchObject({ type: "feedback_fixed", title: "你反馈的问题已修复" });
    window.removeEventListener("v2note:notification", listener);
  });

  it("should_show_toast_when_push_received", () => {
    renderHook(() => useProactiveNudge());
    messageHandler?.({
      type: "notification.push",
      payload: { type: "feedback_fixed", title: "你反馈的问题已修复", body: "..." },
    });

    expect(fabNotify.info).toHaveBeenCalledWith("你反馈的问题已修复");
  });

  it("should_not_dispatch_for_other_message_types", () => {
    const listener = vi.fn();
    window.addEventListener("v2note:notification", listener);

    renderHook(() => useProactiveNudge());
    messageHandler?.({ type: "proactive.morning_briefing", payload: { text: "早报" } });

    expect(listener).not.toHaveBeenCalled();
    window.removeEventListener("v2note:notification", listener);
  });
});
