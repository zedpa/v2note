/**
 * 反馈闭环 — 状态机/签名/发布登记/确认 单元测试
 * spec: feedback-loop.md 场景 2.1/2.2/3.1/3.2/4.1/4.2 + 边界条件
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "node:crypto";

// ── Mock 依赖 ──

vi.mock("../db/repositories/feedback.js", () => ({
  findByIssue: vi.fn(),
  updateStatus: vi.fn(),
  advanceFixedPendingRelease: vi.fn(),
  findById: vi.fn(),
  linkIssue: vi.fn(),
  applyTriageResult: vi.fn(),
  markDuplicate: vi.fn(),
}));

vi.mock("../handlers/triage.js", () => ({
  triageReport: vi.fn(),
  checkDuplicate: vi.fn(),
}));

vi.mock("../lib/sentry.js", () => ({
  captureException: vi.fn(),
}));

vi.mock("../db/repositories/notification.js", () => ({
  create: vi.fn(),
}));

vi.mock("../lib/github.js", () => ({
  addIssueComment: vi.fn(),
  closeIssue: vi.fn(),
  reopenIssue: vi.fn(),
  createGitHubIssue: vi.fn(),
}));

// B1: WS 推送通道（proactive engine 单例）
const sendToUserMock = vi.fn(() => true);
vi.mock("../proactive/engine.js", () => ({
  getProactiveEngine: () => ({ sendToUser: sendToUserMock }),
}));

import {
  resolveIssueTransition,
  applyIssueEvent,
  registerRelease,
  confirmFeedback,
  verifyGitHubSignature,
  handleGitHubWebhook,
  getWebhookSecret,
  checkInternalToken,
  warnIfInsecureDefaults,
  processFeedbackAsync,
} from "./feedback-loop.js";
import { triageReport, checkDuplicate } from "../handlers/triage.js";
import { captureException } from "../lib/sentry.js";
import * as feedbackRepo from "../db/repositories/feedback.js";
import * as notificationRepo from "../db/repositories/notification.js";
import { addIssueComment, closeIssue, reopenIssue, createGitHubIssue } from "../lib/github.js";

function makeRow(overrides: Record<string, any> = {}) {
  return {
    id: "fb-1",
    user_id: "u-1",
    description: "录音完成后时间线不显示",
    category: "bug",
    title: "[voice] 录音完成后时间线不显示记录",
    status: "fixing",
    close_reason: null,
    github_issue: 42,
    status_at: "2026-09-10T00:00:00.000Z",
    created_at: "2026-09-09T00:00:00.000Z",
    ...overrides,
  };
}

function sign(body: string, secret: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.GITHUB_WEBHOOK_SECRET;
  delete process.env.INTERNAL_API_TOKEN;
  delete process.env.NODE_ENV;
});

// ── resolveIssueTransition（纯函数，状态机） ──

describe("resolveIssueTransition", () => {
  // 场景 4.1
  it("should_return_fixed_pending_release_when_bug_issue_closed_completed", () => {
    const t = resolveIssueTransition(makeRow({ status: "fixing" }), {
      action: "closed",
      stateReason: "completed",
      eventAt: "2026-09-11T00:00:00.000Z",
    });
    expect(t).toEqual({ status: "fixed_pending_release", closeReason: null });
  });

  it("should_return_fixed_pending_release_when_duplicate_row_issue_closed_completed", () => {
    // 并入的重复条目同样记录 github_issue，跟随回流
    const t = resolveIssueTransition(makeRow({ status: "duplicate" }), {
      action: "closed",
      stateReason: "completed",
      eventAt: "2026-09-11T00:00:00.000Z",
    });
    expect(t).toEqual({ status: "fixed_pending_release", closeReason: null });
  });

  // 边界：feature/question/other 类 Issue 关闭 → closed(manual)，不发回访
  it("should_return_closed_manual_when_non_bug_issue_closed_completed", () => {
    const t = resolveIssueTransition(makeRow({ category: "feature" }), {
      action: "closed",
      stateReason: "completed",
      eventAt: "2026-09-11T00:00:00.000Z",
    });
    expect(t).toEqual({ status: "closed", closeReason: "manual" });
  });

  // 边界：not_planned → closed(wontfix)
  it("should_return_closed_wontfix_when_issue_closed_not_planned", () => {
    const t = resolveIssueTransition(makeRow(), {
      action: "closed",
      stateReason: "not_planned",
      eventAt: "2026-09-11T00:00:00.000Z",
    });
    expect(t).toEqual({ status: "closed", closeReason: "wontfix" });
  });

  // 场景 4.2：reopened → fixing（处理中）
  it("should_return_fixing_when_issue_reopened_from_awaiting_confirm", () => {
    const t = resolveIssueTransition(makeRow({ status: "awaiting_confirm" }), {
      action: "reopened",
      stateReason: null,
      eventAt: "2026-09-11T00:00:00.000Z",
    });
    expect(t).toEqual({ status: "fixing", closeReason: null });
  });

  it("should_return_fixing_when_issue_reopened_from_closed", () => {
    const t = resolveIssueTransition(
      makeRow({ status: "closed", close_reason: "user_confirmed" }),
      { action: "reopened", stateReason: null, eventAt: "2026-09-11T00:00:00.000Z" },
    );
    expect(t).toEqual({ status: "fixing", closeReason: null });
  });

  it("should_return_null_when_issue_reopened_while_already_fixing", () => {
    const t = resolveIssueTransition(makeRow({ status: "fixing" }), {
      action: "reopened",
      stateReason: null,
      eventAt: "2026-09-11T00:00:00.000Z",
    });
    expect(t).toBeNull();
  });

  it("should_return_null_when_closed_event_arrives_for_already_closed_row", () => {
    // 用户确认后网关主动 closeIssue 触发的 webhook 回显，不得把状态拉回 fixed_pending_release
    const t = resolveIssueTransition(
      makeRow({ status: "closed", close_reason: "user_confirmed" }),
      { action: "closed", stateReason: "completed", eventAt: "2026-09-11T00:00:00.000Z" },
    );
    expect(t).toBeNull();
  });

  it("should_return_null_when_bug_row_awaiting_confirm_receives_closed_event", () => {
    // 已推进到待确认，重复/迟到的 closed 事件不回退状态
    const t = resolveIssueTransition(makeRow({ status: "awaiting_confirm" }), {
      action: "closed",
      stateReason: "completed",
      eventAt: "2026-09-11T00:00:00.000Z",
    });
    expect(t).toBeNull();
  });

  // 边界：乱序收敛 — 旧事件不覆盖新状态
  it("should_return_null_when_event_older_than_status_at", () => {
    const t = resolveIssueTransition(makeRow({ status_at: "2026-09-12T00:00:00.000Z" }), {
      action: "closed",
      stateReason: "completed",
      eventAt: "2026-09-11T00:00:00.000Z",
    });
    expect(t).toBeNull();
  });

  // 边界：同一事件重复投递（时间戳相等）→ 幂等允许，结果相同
  it("should_apply_when_event_timestamp_equals_status_at", () => {
    const t = resolveIssueTransition(makeRow({ status_at: "2026-09-11T00:00:00.000Z" }), {
      action: "closed",
      stateReason: "completed",
      eventAt: "2026-09-11T00:00:00.000Z",
    });
    expect(t).toEqual({ status: "fixed_pending_release", closeReason: null });
  });
});

// ── applyIssueEvent ──

describe("applyIssueEvent", () => {
  it("should_update_all_rows_sharing_issue_number_including_duplicates", async () => {
    vi.mocked(feedbackRepo.findByIssue).mockResolvedValue([
      makeRow({ id: "fb-1", status: "fixing" }),
      makeRow({ id: "fb-2", status: "duplicate", user_id: "u-2" }),
    ] as any);
    vi.mocked(feedbackRepo.updateStatus).mockResolvedValue(true);

    const result = await applyIssueEvent(42, {
      action: "closed",
      stateReason: "completed",
      eventAt: "2026-09-11T00:00:00.000Z",
    });

    expect(result.updated).toBe(2);
    expect(feedbackRepo.updateStatus).toHaveBeenCalledWith(
      "fb-1",
      "fixed_pending_release",
      expect.objectContaining({ closeReason: null }),
    );
    expect(feedbackRepo.updateStatus).toHaveBeenCalledWith(
      "fb-2",
      "fixed_pending_release",
      expect.objectContaining({ closeReason: null }),
    );
  });

  // 边界：webhook 携带的 issue number 无对应反馈 → 忽略不报错
  it("should_ignore_event_when_issue_number_has_no_feedback", async () => {
    vi.mocked(feedbackRepo.findByIssue).mockResolvedValue([]);

    const result = await applyIssueEvent(999, {
      action: "closed",
      stateReason: "completed",
      eventAt: "2026-09-11T00:00:00.000Z",
    });

    expect(result.updated).toBe(0);
    expect(feedbackRepo.updateStatus).not.toHaveBeenCalled();
  });

  it("should_skip_rows_where_transition_is_null", async () => {
    vi.mocked(feedbackRepo.findByIssue).mockResolvedValue([
      makeRow({ id: "fb-1", status: "closed", close_reason: "user_confirmed" }),
    ] as any);

    const result = await applyIssueEvent(42, {
      action: "closed",
      stateReason: "completed",
      eventAt: "2026-09-11T00:00:00.000Z",
    });

    expect(result.updated).toBe(0);
    expect(feedbackRepo.updateStatus).not.toHaveBeenCalled();
  });
});

// ── registerRelease（场景 2.1/2.2 + 幂等） ──

describe("registerRelease", () => {
  // 场景 2.1
  it("should_advance_fixed_pending_bugs_to_awaiting_confirm_and_notify_users", async () => {
    vi.mocked(feedbackRepo.advanceFixedPendingRelease).mockResolvedValue([
      makeRow({ id: "fb-1", user_id: "u-1" }),
      makeRow({ id: "fb-2", user_id: "u-2" }), // 并入的重复条目的提交者同样收到回访
    ] as any);

    const result = await registerRelease("v0.3.5");

    expect(feedbackRepo.advanceFixedPendingRelease).toHaveBeenCalledWith("v0.3.5");
    expect(result.advanced).toBe(2);
    expect(notificationRepo.create).toHaveBeenCalledTimes(2);
    expect(notificationRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "u-1",
        type: "feedback_fixed",
      }),
    );
    // 通知文案包含版本号与确认询问
    const body = vi.mocked(notificationRepo.create).mock.calls[0][0].body!;
    expect(body).toContain("v0.3.5");
    expect(body).toContain("是否已解决");
  });

  // 边界：同一版本重复登记 → 幂等，不重复通知
  it("should_not_notify_again_when_same_version_registered_twice", async () => {
    vi.mocked(feedbackRepo.advanceFixedPendingRelease)
      .mockResolvedValueOnce([makeRow()] as any)
      .mockResolvedValueOnce([]); // 第二次：状态已推进，无匹配行

    await registerRelease("v0.3.5");
    const second = await registerRelease("v0.3.5");

    expect(second.advanced).toBe(0);
    expect(notificationRepo.create).toHaveBeenCalledTimes(1);
  });

  // 场景 2.2：没有 fixed_pending_release 的反馈时不发通知
  it("should_not_notify_when_nothing_pending_release", async () => {
    vi.mocked(feedbackRepo.advanceFixedPendingRelease).mockResolvedValue([]);

    const result = await registerRelease("v0.3.5");

    expect(result.advanced).toBe(0);
    expect(notificationRepo.create).not.toHaveBeenCalled();
  });

  // B1: 回访通知除写库外还需 WS 实时推送到在线用户
  it("should_push_ws_notification_when_user_online", async () => {
    vi.mocked(feedbackRepo.advanceFixedPendingRelease).mockResolvedValue([makeRow()] as any);

    await registerRelease("v0.3.5");

    expect(sendToUserMock).toHaveBeenCalledWith(
      "u-1",
      expect.objectContaining({
        type: "notification.push",
        payload: expect.objectContaining({ type: "feedback_fixed" }),
      }),
    );
  });

  it("should_still_persist_when_user_offline", async () => {
    sendToUserMock.mockReturnValueOnce(false); // 离线：WS 不在线，靠通知中心拉取兜底
    vi.mocked(feedbackRepo.advanceFixedPendingRelease).mockResolvedValue([makeRow()] as any);

    const result = await registerRelease("v0.3.5");

    expect(notificationRepo.create).toHaveBeenCalledTimes(1);
    expect(result.notified).toBe(1);
  });

  // S4: 单条通知失败不中断整体
  it("should_continue_notify_when_one_notification_fails", async () => {
    vi.mocked(feedbackRepo.advanceFixedPendingRelease).mockResolvedValue([
      makeRow({ id: "fb-1", user_id: "u-1" }),
      makeRow({ id: "fb-2", user_id: "u-2" }),
      makeRow({ id: "fb-3", user_id: "u-3" }),
    ] as any);
    vi.mocked(notificationRepo.create)
      .mockRejectedValueOnce(new Error("db hiccup"))
      .mockResolvedValue({} as any);

    const result = await registerRelease("v0.3.5");

    expect(result.advanced).toBe(3);
    expect(result.notified).toBe(2);
    expect(result.failed).toBe(1);
    // 后续行仍然推送
    expect(sendToUserMock).toHaveBeenCalledWith("u-3", expect.anything());
  });

  // B3: sentry 行（user_id=null）不参与回访
  it("should_skip_notification_for_sentry_rows_without_user", async () => {
    vi.mocked(feedbackRepo.advanceFixedPendingRelease).mockResolvedValue([
      makeRow({ id: "fb-sentry", user_id: null }),
      makeRow({ id: "fb-1", user_id: "u-1" }),
    ] as any);

    const result = await registerRelease("v0.3.5");

    expect(notificationRepo.create).toHaveBeenCalledTimes(1);
    expect(result.notified).toBe(1);
  });
});

// ── confirmFeedback（场景 3.1/3.2 + 幂等 + 越权） ──

describe("confirmFeedback", () => {
  // 场景 3.1
  it("should_close_with_user_confirmed_when_resolved_true", async () => {
    vi.mocked(feedbackRepo.findById).mockResolvedValue(
      makeRow({ status: "awaiting_confirm" }) as any,
    );

    const result = await confirmFeedback("fb-1", "u-1", true);

    expect(result).toMatchObject({ ok: true, httpStatus: 200, body: { status: "closed" } });
    expect(feedbackRepo.updateStatus).toHaveBeenCalledWith(
      "fb-1",
      "closed",
      expect.objectContaining({ closeReason: "user_confirmed" }),
    );
    // 对应 Issue 追加确认评论并关闭
    expect(addIssueComment).toHaveBeenCalledWith(42, expect.stringContaining("确认"));
    expect(closeIssue).toHaveBeenCalledWith(42);
  });

  // 场景 3.2
  it("should_reopen_and_append_note_when_resolved_false", async () => {
    vi.mocked(feedbackRepo.findById).mockResolvedValue(
      makeRow({ status: "awaiting_confirm" }) as any,
    );

    const result = await confirmFeedback("fb-1", "u-1", false, "问题依然存在");

    expect(result).toMatchObject({ ok: true, httpStatus: 200, body: { status: "reopened" } });
    expect(feedbackRepo.updateStatus).toHaveBeenCalledWith(
      "fb-1",
      "reopened",
      expect.objectContaining({ closeReason: null }),
    );
    expect(reopenIssue).toHaveBeenCalledWith(42);
    expect(addIssueComment).toHaveBeenCalledWith(42, expect.stringContaining("问题依然存在"));
  });

  it("should_skip_github_calls_when_no_issue_linked", async () => {
    vi.mocked(feedbackRepo.findById).mockResolvedValue(
      makeRow({ status: "awaiting_confirm", github_issue: null }) as any,
    );

    const result = await confirmFeedback("fb-1", "u-1", true);

    expect(result).toMatchObject({ ok: true });
    expect(closeIssue).not.toHaveBeenCalled();
    expect(addIssueComment).not.toHaveBeenCalled();
  });

  // 接口约定：:id 必须属于当前用户，否则 404（不泄露存在性）
  it("should_return_404_when_feedback_belongs_to_another_user", async () => {
    vi.mocked(feedbackRepo.findById).mockResolvedValue(
      makeRow({ user_id: "u-other" }) as any,
    );

    const result = await confirmFeedback("fb-1", "u-1", true);

    expect(result.httpStatus).toBe(404);
    expect(feedbackRepo.updateStatus).not.toHaveBeenCalled();
  });

  it("should_return_404_when_feedback_not_found", async () => {
    vi.mocked(feedbackRepo.findById).mockResolvedValue(null);

    const result = await confirmFeedback("fb-x", "u-1", true);

    expect(result.httpStatus).toBe(404);
  });

  // 边界：点击时已不处于待确认状态 → 幂等返回当前状态
  it("should_return_current_status_when_not_awaiting_confirm", async () => {
    vi.mocked(feedbackRepo.findById).mockResolvedValue(
      makeRow({ status: "closed", close_reason: "timeout" }) as any,
    );

    const result = await confirmFeedback("fb-1", "u-1", true);

    expect(result).toMatchObject({ ok: true, httpStatus: 200, body: { status: "closed" } });
    expect(feedbackRepo.updateStatus).not.toHaveBeenCalled();
    expect(closeIssue).not.toHaveBeenCalled();
  });

  // S2: 并发守卫 — UPDATE 带 status='awaiting_confirm' 条件，0 行受影响时按幂等返回当前状态
  it("should_pass_status_guard_to_update_for_race_safety", async () => {
    vi.mocked(feedbackRepo.findById).mockResolvedValue(
      makeRow({ status: "awaiting_confirm" }) as any,
    );
    vi.mocked(feedbackRepo.updateStatus).mockResolvedValue(true);

    await confirmFeedback("fb-1", "u-1", true);

    expect(feedbackRepo.updateStatus).toHaveBeenCalledWith(
      "fb-1",
      "closed",
      expect.objectContaining({ onlyIfStatus: "awaiting_confirm" }),
    );
  });

  it("should_return_current_status_when_guarded_update_loses_race", async () => {
    // 双击/与 auto-close 竞态：读取时是 awaiting_confirm，更新时已被并发改成 closed
    vi.mocked(feedbackRepo.findById)
      .mockResolvedValueOnce(makeRow({ status: "awaiting_confirm" }) as any)
      .mockResolvedValueOnce(makeRow({ status: "closed", close_reason: "timeout" }) as any);
    vi.mocked(feedbackRepo.updateStatus).mockResolvedValue(false); // 守卫拦截，0 行更新

    const result = await confirmFeedback("fb-1", "u-1", true);

    expect(result).toMatchObject({ ok: true, httpStatus: 200, body: { status: "closed" } });
    // 竞态落败方不得再触发 GitHub 副作用
    expect(closeIssue).not.toHaveBeenCalled();
    expect(addIssueComment).not.toHaveBeenCalled();
  });
});

// ── webhook 签名校验 ──

describe("verifyGitHubSignature", () => {
  const secret = "test-secret";
  const body = JSON.stringify({ action: "closed" });

  it("should_accept_valid_signature", () => {
    expect(verifyGitHubSignature(body, sign(body, secret), secret)).toBe(true);
  });

  it("should_reject_invalid_signature", () => {
    expect(verifyGitHubSignature(body, sign(body, "wrong-secret"), secret)).toBe(false);
  });

  it("should_reject_missing_signature", () => {
    expect(verifyGitHubSignature(body, undefined, secret)).toBe(false);
  });

  it("should_reject_malformed_signature_prefix", () => {
    expect(verifyGitHubSignature(body, "md5=abc", secret)).toBe(false);
  });
});

// ── 环境变量降级 ──

describe("env degradation", () => {
  it("should_return_e2e_default_secret_when_not_configured_in_non_production", () => {
    expect(getWebhookSecret()).toBe("e2e-webhook-secret");
  });

  it("should_return_null_when_secret_not_configured_in_production", () => {
    process.env.NODE_ENV = "production";
    expect(getWebhookSecret()).toBeNull();
  });

  it("should_accept_configured_internal_token", () => {
    process.env.INTERNAL_API_TOKEN = "real-token";
    expect(checkInternalToken("Bearer real-token")).toBe(true);
    expect(checkInternalToken("Bearer other")).toBe(false);
  });

  it("should_accept_e2e_default_token_in_non_production", () => {
    expect(checkInternalToken("Bearer e2e-internal-token")).toBe(true);
  });

  it("should_reject_all_internal_calls_when_token_unconfigured_in_production", () => {
    process.env.NODE_ENV = "production";
    expect(checkInternalToken("Bearer e2e-internal-token")).toBe(false);
    expect(checkInternalToken("Bearer anything")).toBe(false);
  });

  // S5: timingSafeEqual — 长度不同的 token 直接拒绝（不抛错）
  it("should_reject_token_with_different_length_safely", () => {
    process.env.INTERNAL_API_TOKEN = "real-token";
    expect(checkInternalToken("Bearer x")).toBe(false);
    expect(checkInternalToken("")).toBe(false);
    expect(checkInternalToken(undefined)).toBe(false);
  });
});

// ── S5: 非 production 缺配置时启动告警 ──

describe("warnIfInsecureDefaults", () => {
  it("should_warn_when_secrets_missing_in_non_production", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    warnIfInsecureDefaults();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("GITHUB_WEBHOOK_SECRET"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("INTERNAL_API_TOKEN"));
    warn.mockRestore();
  });

  it("should_not_warn_when_secrets_configured", () => {
    process.env.GITHUB_WEBHOOK_SECRET = "s";
    process.env.INTERNAL_API_TOKEN = "t";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    warnIfInsecureDefaults();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("should_not_warn_in_production_even_when_missing", () => {
    // production 缺失时由端点直接拒绝（503/401），不打「使用默认值」的误导性告警
    process.env.NODE_ENV = "production";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    warnIfInsecureDefaults();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

// ── handleGitHubWebhook（签名 + 事件分发） ──

describe("handleGitHubWebhook", () => {
  function issuePayload(action: string, stateReason: string | null = null) {
    return JSON.stringify({
      action,
      issue: {
        number: 42,
        state_reason: stateReason,
        closed_at: action === "closed" ? "2026-09-11T00:00:00.000Z" : null,
        updated_at: "2026-09-11T00:00:00.000Z",
      },
    });
  }

  // 边界：签名不合法 → 401，不处理事件
  it("should_return_401_when_signature_invalid", async () => {
    const body = issuePayload("closed", "completed");
    const result = await handleGitHubWebhook({
      rawBody: body,
      signature: sign(body, "wrong"),
      event: "issues",
    });
    expect(result.httpStatus).toBe(401);
    expect(feedbackRepo.findByIssue).not.toHaveBeenCalled();
  });

  it("should_ignore_non_issues_events", async () => {
    const body = issuePayload("closed", "completed");
    const result = await handleGitHubWebhook({
      rawBody: body,
      signature: sign(body, "e2e-webhook-secret"),
      event: "push",
    });
    expect(result.httpStatus).toBe(200);
    expect(result.body.status).toBe("ignored");
  });

  it("should_process_closed_event_and_update_feedback_rows", async () => {
    vi.mocked(feedbackRepo.findByIssue).mockResolvedValue([makeRow()] as any);
    vi.mocked(feedbackRepo.updateStatus).mockResolvedValue(true);

    const body = issuePayload("closed", "completed");
    const result = await handleGitHubWebhook({
      rawBody: body,
      signature: sign(body, "e2e-webhook-secret"),
      event: "issues",
    });

    expect(result.httpStatus).toBe(200);
    expect(result.body).toMatchObject({ status: "ok", updated: 1 });
  });

  it("should_return_503_when_secret_unconfigured_in_production", async () => {
    process.env.NODE_ENV = "production";
    const body = issuePayload("closed", "completed");
    const result = await handleGitHubWebhook({
      rawBody: body,
      signature: sign(body, "e2e-webhook-secret"),
      event: "issues",
    });
    expect(result.httpStatus).toBe(503);
  });

  it("should_ignore_unhandled_actions_like_labeled", async () => {
    const body = issuePayload("labeled");
    const result = await handleGitHubWebhook({
      rawBody: body,
      signature: sign(body, "e2e-webhook-secret"),
      event: "issues",
    });
    expect(result.body.status).toBe("ignored");
  });
});

// ── processFeedbackAsync（提交异步管线：分诊 → 去重 → 建单 → 状态推进） ──
// spec: feedback-loop.md 场景 1.2/1.3 — 提交即时返回，状态异步流转

describe("processFeedbackAsync", () => {
  const TRIAGE = {
    title: "[voice] 录音完成后时间线不显示记录",
    severity: "P1",
    domain: "voice",
    labels: ["bug", "P1", "voice"],
    body: "## 问题描述\n...",
    isDuplicate: false,
  };

  const INPUT = {
    feedbackId: "fb-1",
    source: "in-app" as const,
    description: "录音完成后时间线不显示记录",
    platform: "web",
    userId: "u-1",
  };

  beforeEach(() => {
    for (const fn of [
      triageReport, checkDuplicate, createGitHubIssue,
      feedbackRepo.applyTriageResult, feedbackRepo.markDuplicate,
      feedbackRepo.linkIssue, feedbackRepo.updateStatus,
    ]) {
      (fn as ReturnType<typeof vi.fn>).mockReset();
    }
    vi.mocked(triageReport).mockResolvedValue(TRIAGE as any);
    vi.mocked(createGitHubIssue).mockResolvedValue({ number: 42 } as any);
  });

  it("should_apply_triage_and_link_issue_and_mark_fixing_when_new_issue", async () => {
    vi.mocked(checkDuplicate).mockResolvedValue({ isDuplicate: false, embedding: [0.1] });

    await processFeedbackAsync(INPUT);

    expect(feedbackRepo.applyTriageResult).toHaveBeenCalledWith(
      "fb-1",
      expect.objectContaining({ title: TRIAGE.title, severity: "P1", domain: "voice", embedding: [0.1] }),
    );
    expect(createGitHubIssue).toHaveBeenCalledWith(
      expect.objectContaining({ title: TRIAGE.title, labels: TRIAGE.labels }),
    );
    expect(feedbackRepo.linkIssue).toHaveBeenCalledWith("fb-1", 42);
    expect(feedbackRepo.updateStatus).toHaveBeenCalledWith(
      "fb-1", "fixing", expect.objectContaining({ closeReason: null }),
    );
  });

  // 场景 1.3：后台识别重复 → 标记 duplicate 并指向原条目
  it("should_mark_duplicate_and_comment_when_similar_feedback_exists", async () => {
    vi.mocked(checkDuplicate).mockResolvedValue({
      isDuplicate: true,
      similarIssue: 42,
      similarFeedbackId: "fb-original",
      embedding: [0.1],
    });

    await processFeedbackAsync(INPUT);

    expect(feedbackRepo.markDuplicate).toHaveBeenCalledWith(
      "fb-1",
      expect.objectContaining({ duplicateOf: "fb-original", githubIssue: 42 }),
    );
    expect(addIssueComment).toHaveBeenCalledWith(42, expect.stringContaining("疑似重复"));
    // 重复分支不建单不推进 fixing
    expect(createGitHubIssue).not.toHaveBeenCalled();
    expect(feedbackRepo.updateStatus).not.toHaveBeenCalled();
  });

  it("should_not_comment_when_duplicate_target_has_no_issue", async () => {
    vi.mocked(checkDuplicate).mockResolvedValue({
      isDuplicate: true,
      similarIssue: null,
      similarFeedbackId: "fb-original",
      embedding: [0.1],
    });

    await processFeedbackAsync(INPUT);

    expect(feedbackRepo.markDuplicate).toHaveBeenCalled();
    expect(addIssueComment).not.toHaveBeenCalled();
  });

  // 边界：GitHub 不可用（返回 null）→ 行保持 received，等补关联
  it("should_keep_received_when_github_unavailable", async () => {
    vi.mocked(checkDuplicate).mockResolvedValue({ isDuplicate: false, embedding: [0.1] });
    vi.mocked(createGitHubIssue).mockResolvedValue(null);

    await processFeedbackAsync(INPUT);

    expect(feedbackRepo.applyTriageResult).toHaveBeenCalled();
    expect(feedbackRepo.linkIssue).not.toHaveBeenCalled();
    expect(feedbackRepo.updateStatus).not.toHaveBeenCalled();
  });

  // 边界：GitHub API 抛错 → 容错不抛出，行保持 received
  it("should_not_throw_when_github_api_fails", async () => {
    vi.mocked(checkDuplicate).mockResolvedValue({ isDuplicate: false, embedding: [0.1] });
    vi.mocked(createGitHubIssue).mockRejectedValue(new Error("GitHub API error: 502"));

    await expect(processFeedbackAsync(INPUT)).resolves.toBeUndefined();
    expect(feedbackRepo.linkIssue).not.toHaveBeenCalled();
  });

  // 边界：分诊失败 → 记日志 + captureException，行保持 received，不抛出
  it("should_log_and_swallow_when_triage_fails", async () => {
    vi.mocked(triageReport).mockRejectedValue(new Error("LLM timeout"));

    await expect(processFeedbackAsync(INPUT)).resolves.toBeUndefined();

    expect(captureException).toHaveBeenCalled();
    expect(feedbackRepo.applyTriageResult).not.toHaveBeenCalled();
    expect(feedbackRepo.updateStatus).not.toHaveBeenCalled();
  });

  // 边界：去重嵌入不可用 → 跳过去重照常建单（embedding 为空落库）
  it("should_proceed_without_dedup_when_embedding_unavailable", async () => {
    vi.mocked(checkDuplicate).mockResolvedValue({ isDuplicate: false, embedding: null });

    await processFeedbackAsync(INPUT);

    expect(feedbackRepo.applyTriageResult).toHaveBeenCalledWith(
      "fb-1",
      expect.objectContaining({ embedding: null }),
    );
    expect(createGitHubIssue).toHaveBeenCalled();
  });

  // sentry 来源：走同一管线，labels 带 sentry 标记
  it("should_tag_sentry_label_when_source_is_sentry", async () => {
    vi.mocked(checkDuplicate).mockResolvedValue({ isDuplicate: false, embedding: [0.1] });

    await processFeedbackAsync({
      feedbackId: "fb-sentry",
      source: "sentry",
      description: "TypeError: Cannot read properties of undefined",
      sentryIssue: { title: "TypeError: ...", culprit: "app/page.tsx", count: 3 },
    });

    expect(createGitHubIssue).toHaveBeenCalledWith(
      expect.objectContaining({ labels: [...TRIAGE.labels, "sentry"] }),
    );
    expect(feedbackRepo.updateStatus).toHaveBeenCalledWith(
      "fb-sentry", "fixing", expect.objectContaining({ closeReason: null }),
    );
  });
});
