/**
 * ProactiveEngine.sendToUser — 单元测试
 * spec: feedback-loop.md 场景 2.1（回访通知实时推送通道，B1）
 */
import { describe, it, expect, vi } from "vitest";
import { WebSocket } from "ws";

// engine 的重依赖全部 mock 掉，只测 sendToUser 行为
vi.mock("../db/repositories/index.js", () => ({
  todoRepo: {},
  recordRepo: {},
  goalRepo: {},
  notificationRepo: {},
}));
vi.mock("../db/repositories/daily-briefing.js", () => ({}));
vi.mock("../diary/manager.js", () => ({ regenerateSummary: vi.fn(), extractToMemory: vi.fn() }));
vi.mock("../handlers/digest.js", () => ({ digestRecords: vi.fn() }));
vi.mock("../cognitive/daily-cycle.js", () => ({ runDailyCognitiveCycle: vi.fn() }));
vi.mock("../handlers/daily-loop.js", () => ({
  generateMorningBriefing: vi.fn(),
  generateEveningSummary: vi.fn(),
}));

import { ProactiveEngine } from "./engine.js";

describe("ProactiveEngine.sendToUser", () => {
  it("should_send_message_when_user_online", () => {
    const engine = new ProactiveEngine();
    const ws = { readyState: WebSocket.OPEN, send: vi.fn() };
    engine.registerUser("u-1", ws as any);

    const msg = { type: "notification.push", payload: { type: "feedback_fixed", title: "t", body: "b" } };
    const ok = engine.sendToUser("u-1", msg);

    expect(ok).toBe(true);
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify(msg));
  });

  it("should_return_false_when_user_not_connected", () => {
    const engine = new ProactiveEngine();

    expect(engine.sendToUser("ghost", { type: "notification.push" })).toBe(false);
  });

  it("should_return_false_when_ws_not_open", () => {
    const engine = new ProactiveEngine();
    const ws = { readyState: WebSocket.CLOSED, send: vi.fn() };
    engine.registerUser("u-1", ws as any);

    expect(engine.sendToUser("u-1", { type: "notification.push" })).toBe(false);
    expect(ws.send).not.toHaveBeenCalled();
  });
});
