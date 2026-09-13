/**
 * 反馈路由 — 单元测试
 * spec: feedback-loop.md 场景 1.1/1.2/1.3/3.1/3.2 + 接口约定
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock 依赖 ──

vi.mock("../lib/http-helpers.js", () => ({
  sendJson: vi.fn(),
  sendError: vi.fn(),
  getUserId: vi.fn(() => "u-1"),
  readBody: vi.fn(),
  readRawBody: vi.fn(),
}));

vi.mock("../handlers/triage.js", () => ({
  triageReport: vi.fn(),
  checkDuplicate: vi.fn(),
}));

vi.mock("../handlers/feedback-loop.js", () => ({
  confirmFeedback: vi.fn(),
  handleGitHubWebhook: vi.fn(),
  registerRelease: vi.fn(),
  checkInternalToken: vi.fn(),
  processFeedbackAsync: vi.fn(),
}));

vi.mock("../lib/github.js", () => ({
  createGitHubIssue: vi.fn(),
  addIssueComment: vi.fn(),
}));

vi.mock("../db/repositories/feedback.js", () => ({
  create: vi.fn(),
  findByUser: vi.fn(),
  findById: vi.fn(),
  linkIssue: vi.fn(),
  updateStatus: vi.fn(),
}));

vi.mock("../lib/sentry.js", () => ({
  captureException: vi.fn(),
}));

import { sendJson, sendError, getUserId, readBody, readRawBody } from "../lib/http-helpers.js";
import { triageReport, checkDuplicate } from "../handlers/triage.js";
import {
  confirmFeedback,
  handleGitHubWebhook,
  registerRelease,
  checkInternalToken,
  processFeedbackAsync,
} from "../handlers/feedback-loop.js";
import { createGitHubIssue, addIssueComment } from "../lib/github.js";
import * as feedbackRepo from "../db/repositories/feedback.js";
import { registerFeedbackRoutes } from "./feedback.js";

// ── 捕获注册的 handler ──

type Handler = (req: any, res: any, params: any, query: any) => Promise<void>;
const handlers = new Map<string, Handler>();

const fakeRouter = {
  get: vi.fn((path: string, h: Handler) => handlers.set(`GET ${path}`, h)),
  post: vi.fn((path: string, h: Handler) => handlers.set(`POST ${path}`, h)),
  patch: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
};

const TRIAGE_RESULT = {
  title: "[voice] 录音完成后时间线不显示记录",
  severity: "P1",
  domain: "voice",
  labels: ["bug", "P1", "voice"],
  body: "## 问题描述\n...",
  isDuplicate: false,
};

function makeFeedbackRow(overrides: Record<string, any> = {}) {
  return {
    id: "fb-1",
    user_id: "u-1",
    description: "录音完成后时间线不显示记录",
    category: "bug",
    platform: "web",
    title: TRIAGE_RESULT.title,
    status: "received",
    close_reason: null,
    github_issue: null,
    created_at: "2026-09-13T01:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks 不清实现——显式 reset 防止 mockRejectedValue 等泄漏到后续用例
  for (const fn of [
    readBody, readRawBody, triageReport, checkDuplicate,
    createGitHubIssue, addIssueComment,
    feedbackRepo.create, feedbackRepo.findByUser, feedbackRepo.findById,
    feedbackRepo.linkIssue, feedbackRepo.updateStatus,
    confirmFeedback, handleGitHubWebhook, registerRelease, checkInternalToken,
    processFeedbackAsync,
  ]) {
    (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  handlers.clear();
  registerFeedbackRoutes(fakeRouter as any);
  vi.mocked(getUserId).mockReturnValue("u-1");
});

// ── POST /api/v1/feedback（场景 1.2/1.3 — 同步落库即返回，分诊/去重/建单异步） ──

describe("POST /api/v1/feedback", () => {
  function setupSubmit() {
    vi.mocked(readBody).mockResolvedValue({
      description: "录音完成后时间线不显示记录",
      category: "bug",
      platform: "web",
    });
    vi.mocked(feedbackRepo.create).mockResolvedValue(makeFeedbackRow() as any);
  }

  // 场景 1.2：提交即落库并立即返回 received（不等待分诊）
  it("should_persist_received_and_respond_immediately", async () => {
    setupSubmit();

    const handler = handlers.get("POST /api/v1/feedback")!;
    await handler({} as any, {} as any, {}, {});

    expect(feedbackRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u-1",
        source: "in-app",
        description: "录音完成后时间线不显示记录",
        category: "bug",
        status: "received",
      }),
    );
    expect(sendJson).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "received", message: expect.stringContaining("感谢反馈") }),
    );
  });

  it("should_trigger_async_pipeline_after_persist", async () => {
    setupSubmit();

    await handlers.get("POST /api/v1/feedback")!({} as any, {} as any, {}, {});

    expect(processFeedbackAsync).toHaveBeenCalledWith(
      expect.objectContaining({ feedbackId: "fb-1", source: "in-app", userId: "u-1" }),
    );
    // 同步路径不直接做分诊（异步管线内执行）
    expect(triageReport).not.toHaveBeenCalled();
  });

  // B4: 落库失败 → 响应仍保持 received 契约，且不重复插入
  it("should_respond_received_without_retry_insert_when_create_fails", async () => {
    vi.mocked(readBody).mockResolvedValue({
      description: "录音完成后时间线不显示记录",
      category: "bug",
    });
    vi.mocked(feedbackRepo.create).mockRejectedValue(new Error("db down"));

    await handlers.get("POST /api/v1/feedback")!({} as any, {} as any, {}, {});

    expect(feedbackRepo.create).toHaveBeenCalledTimes(1);
    expect(processFeedbackAsync).not.toHaveBeenCalled();
    expect(sendJson).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "received" }),
    );
  });

  // 边界：描述少于 5 字 → 拒绝（既有行为保持不变）
  it("should_reject_description_shorter_than_5_chars", async () => {
    vi.mocked(readBody).mockResolvedValue({ description: "太短" });

    await handlers.get("POST /api/v1/feedback")!({} as any, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("5"), 400);
    expect(feedbackRepo.create).not.toHaveBeenCalled();
  });

  // 边界：未登录 → 401（既有鉴权）
  it("should_return_401_when_not_authenticated", async () => {
    vi.mocked(getUserId).mockReturnValue(null);
    vi.mocked(readBody).mockResolvedValue({ description: "录音完成后时间线不显示记录" });

    await handlers.get("POST /api/v1/feedback")!({} as any, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), "Unauthorized", 401);
    expect(feedbackRepo.create).not.toHaveBeenCalled();
  });
});

// ── GET /api/v1/feedback/mine（场景 1.1） ──

describe("GET /api/v1/feedback/mine", () => {
  it("should_return_current_user_feedback_list", async () => {
    vi.mocked(feedbackRepo.findByUser).mockResolvedValue([
      makeFeedbackRow({ id: "fb-2", status: "awaiting_confirm" }),
      makeFeedbackRow({ id: "fb-1" }),
    ] as any);

    await handlers.get("GET /api/v1/feedback/mine")!({} as any, {} as any, {}, {});

    expect(feedbackRepo.findByUser).toHaveBeenCalledWith("u-1");
    const payload = vi.mocked(sendJson).mock.calls[0][1];
    expect(payload.items).toHaveLength(2);
    // 含状态与 close_reason，供前端映射文案
    expect(payload.items[0]).toMatchObject({ id: "fb-2", status: "awaiting_confirm" });
  });

  it("should_return_401_when_not_authenticated", async () => {
    vi.mocked(getUserId).mockReturnValue(null);

    await handlers.get("GET /api/v1/feedback/mine")!({} as any, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), "Unauthorized", 401);
  });

  it("should_return_500_when_db_fails", async () => {
    vi.mocked(feedbackRepo.findByUser).mockRejectedValue(new Error("db down"));

    await handlers.get("GET /api/v1/feedback/mine")!({} as any, {} as any, {}, {});

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 500);
  });
});

// ── POST /api/v1/feedback/:id/confirm（场景 3.1/3.2） ──

describe("POST /api/v1/feedback/:id/confirm", () => {
  it("should_delegate_to_confirmFeedback_with_body_params", async () => {
    vi.mocked(readBody).mockResolvedValue({ resolved: false, note: "问题依然存在" });
    vi.mocked(confirmFeedback).mockResolvedValue({
      ok: true,
      httpStatus: 200,
      body: { status: "reopened" },
    } as any);

    await handlers.get("POST /api/v1/feedback/:id/confirm")!(
      {} as any, {} as any, { id: "fb-1" }, {},
    );

    expect(confirmFeedback).toHaveBeenCalledWith("fb-1", "u-1", false, "问题依然存在");
    expect(sendJson).toHaveBeenCalledWith(expect.anything(), { status: "reopened" }, 200);
  });

  it("should_return_404_status_when_feedback_not_owned", async () => {
    vi.mocked(readBody).mockResolvedValue({ resolved: true });
    vi.mocked(confirmFeedback).mockResolvedValue({
      ok: false,
      httpStatus: 404,
      body: { error: "Not found" },
    } as any);

    await handlers.get("POST /api/v1/feedback/:id/confirm")!(
      {} as any, {} as any, { id: "fb-x" }, {},
    );

    expect(sendJson).toHaveBeenCalledWith(expect.anything(), { error: "Not found" }, 404);
  });

  it("should_return_401_when_not_authenticated", async () => {
    vi.mocked(getUserId).mockReturnValue(null);

    await handlers.get("POST /api/v1/feedback/:id/confirm")!(
      {} as any, {} as any, { id: "fb-1" }, {},
    );

    expect(sendError).toHaveBeenCalledWith(expect.anything(), "Unauthorized", 401);
  });

  // S1: 畸形 body（resolved 非 boolean）→ 400，不得按「未解决」误改状态
  it("should_return_400_when_resolved_is_not_boolean", async () => {
    vi.mocked(readBody).mockResolvedValue({ resolved: "yes" });

    await handlers.get("POST /api/v1/feedback/:id/confirm")!(
      {} as any, {} as any, { id: "fb-1" }, {},
    );

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 400);
    expect(confirmFeedback).not.toHaveBeenCalled();
  });

  it("should_return_400_when_resolved_missing", async () => {
    vi.mocked(readBody).mockResolvedValue({});

    await handlers.get("POST /api/v1/feedback/:id/confirm")!(
      {} as any, {} as any, { id: "fb-1" }, {},
    );

    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.any(String), 400);
    expect(confirmFeedback).not.toHaveBeenCalled();
  });
});

// ── POST /api/v1/webhooks/sentry（B3: 落库 + 同一异步管线） ──

describe("POST /api/v1/webhooks/sentry", () => {
  function sentryBody() {
    return {
      action: "triggered",
      data: {
        issue: {
          title: "TypeError: Cannot read properties of undefined",
          culprit: "app/page.tsx",
          count: 3,
          firstSeen: "2026-09-13T00:00:00Z",
          metadata: {},
        },
      },
    };
  }

  it("should_persist_sentry_row_and_trigger_async_pipeline", async () => {
    vi.mocked(readBody).mockResolvedValue(sentryBody());
    vi.mocked(feedbackRepo.create).mockResolvedValue(makeFeedbackRow({ id: "fb-sentry" }) as any);

    await handlers.get("POST /api/v1/webhooks/sentry")!({ headers: {} } as any, {} as any, {}, {});

    expect(feedbackRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "sentry",
        userId: null,
        status: "received",
      }),
    );
    expect(processFeedbackAsync).toHaveBeenCalledWith(
      expect.objectContaining({ feedbackId: "fb-sentry", source: "sentry" }),
    );
    // 同步路径不直接做分诊
    expect(triageReport).not.toHaveBeenCalled();
    expect(sendJson).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: "received" }),
    );
  });

  it("should_ignore_non_triggered_actions_without_persist", async () => {
    vi.mocked(readBody).mockResolvedValue({ action: "resolved", data: {} });

    await handlers.get("POST /api/v1/webhooks/sentry")!({ headers: {} } as any, {} as any, {}, {});

    expect(feedbackRepo.create).not.toHaveBeenCalled();
    expect(processFeedbackAsync).not.toHaveBeenCalled();
    expect(sendJson).toHaveBeenCalledWith(expect.anything(), { status: "ignored" });
  });
});
