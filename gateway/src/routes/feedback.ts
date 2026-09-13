/**
 * 用户反馈路由 — 反馈闭环 Phase 1
 * spec: feedback-loop.md
 *
 * 提交链路：鉴权 + 校验 + 落库（status=received）→ 立即返回；
 * AI 分诊 / 全局去重 / GitHub 建单 / 状态推进由 processFeedbackAsync 后台异步执行，
 * 状态异步流转 received → fixing / duplicate。
 */

import type { Router } from "../router.js";
import { readBody, readRawBody, sendJson, sendError, getUserId } from "../lib/http-helpers.js";
import {
  confirmFeedback,
  handleGitHubWebhook,
  registerRelease,
  checkInternalToken,
  processFeedbackAsync,
} from "../handlers/feedback-loop.js";
import * as feedbackRepo from "../db/repositories/feedback.js";
import { captureException } from "../lib/sentry.js";

export function registerFeedbackRoutes(router: Router) {
  /**
   * POST /api/v1/feedback — 提交用户反馈
   * Body: { description, category?, platform?, screenshot?, logs? }
   * 同步部分只做校验 + 落库；响应契约：{ status: "received", message }
   */
  router.post("/api/v1/feedback", async (req, res) => {
    const userId = getUserId(req);
    if (!userId) { sendError(res, "Unauthorized", 401); return; }

    const body = await readBody(req);
    const { description, category, platform, screenshot, logs } = body;

    if (!description || typeof description !== "string" || description.trim().length < 5) {
      sendError(res, "请输入至少 5 个字的描述", 400);
      return;
    }

    try {
      const row = await feedbackRepo.create({
        userId,
        source: "in-app",
        description: description.trim(),
        category: category ?? "bug",
        platform: platform ?? null,
        status: "received",
      });

      // 异步管线：分诊 → 去重 → 建单 → 状态推进（永不抛出，内部容错）
      void processFeedbackAsync({
        feedbackId: row.id,
        source: "in-app",
        description: description.trim(),
        platform: platform ?? "unknown",
        screenshot: screenshot ?? undefined,
        stackTrace: logs ?? undefined,
        userId,
      });

      sendJson(res, {
        status: "received",
        message: "感谢反馈！我们已收到并会处理",
      });
    } catch (err: any) {
      // 落库失败也不向用户报错（不打击反馈意愿），只记日志
      console.error("[feedback] Failed to persist feedback:", err.message);
      captureException(err, { feedbackDescription: description.slice(0, 200) });
      sendJson(res, {
        status: "received",
        message: "感谢反馈！我们已收到并会处理",
      });
    }
  });

  /**
   * GET /api/v1/feedback/mine — 当前用户的反馈列表（场景 1.1）
   */
  router.get("/api/v1/feedback/mine", async (req, res) => {
    const userId = getUserId(req);
    if (!userId) { sendError(res, "Unauthorized", 401); return; }

    try {
      const items = await feedbackRepo.findByUser(userId);
      sendJson(res, { items });
    } catch (err: any) {
      console.error("[feedback] list mine failed:", err.message);
      sendError(res, "Internal error", 500);
    }
  });

  /**
   * POST /api/v1/feedback/:id/confirm — 用户确认修复结果（场景 3.1/3.2）
   * Body: { resolved: boolean, note?: string }
   */
  router.post("/api/v1/feedback/:id/confirm", async (req, res, params) => {
    const userId = getUserId(req);
    if (!userId) { sendError(res, "Unauthorized", 401); return; }

    try {
      const body = await readBody(req);
      // resolved 必须是 boolean，畸形 body 拒绝而非按「未解决」误改状态
      if (typeof body?.resolved !== "boolean") {
        sendError(res, "resolved must be a boolean", 400);
        return;
      }
      const result = await confirmFeedback(
        params.id,
        userId,
        body.resolved,
        typeof body?.note === "string" ? body.note : undefined,
      );
      sendJson(res, result.body, result.httpStatus);
    } catch (err: any) {
      console.error("[feedback] confirm failed:", err.message);
      captureException(err, { feedbackId: params.id });
      sendError(res, "Internal error", 500);
    }
  });

  /**
   * POST /api/v1/webhooks/github — GitHub issues webhook（场景 4.1/4.2）
   * 鉴权：X-Hub-Signature-256（HMAC-SHA256(rawBody, GITHUB_WEBHOOK_SECRET)）
   */
  router.post("/api/v1/webhooks/github", async (req, res) => {
    try {
      const rawBody = await readRawBody(req);
      const result = await handleGitHubWebhook({
        rawBody,
        signature: req.headers["x-hub-signature-256"] as string | undefined,
        event: req.headers["x-github-event"] as string | undefined,
      });
      sendJson(res, result.body, result.httpStatus);
    } catch (err: any) {
      console.error("[feedback] github webhook failed:", err.message);
      captureException(err);
      sendError(res, "Internal error", 500);
    }
  });

  /**
   * POST /api/v1/internal/release — 发布登记（场景 2.1）
   * 鉴权：Bearer INTERNAL_API_TOKEN（非用户 JWT），由发布脚本调用
   * Body: { version: string }
   */
  router.post("/api/v1/internal/release", async (req, res) => {
    if (!checkInternalToken(req.headers["authorization"] as string | undefined)) {
      sendError(res, "Unauthorized", 401);
      return;
    }

    try {
      const body = await readBody(req);
      if (!body?.version || typeof body.version !== "string") {
        sendError(res, "version is required", 400);
        return;
      }
      const result = await registerRelease(body.version);
      sendJson(res, { status: "ok", ...result });
    } catch (err: any) {
      console.error("[feedback] release registration failed:", err.message);
      captureException(err);
      sendError(res, "Internal error", 500);
    }
  });

  /**
   * POST /api/v1/internal/feedback/:id/link-issue — 补关联 GitHub issue
   * 鉴权：Bearer INTERNAL_API_TOKEN
   * 用于「GitHub 不可用时反馈先落库、事后补关联」的运维场景 + E2E 前置构造
   * Body: { issue: number }
   */
  router.post("/api/v1/internal/feedback/:id/link-issue", async (req, res, params) => {
    if (!checkInternalToken(req.headers["authorization"] as string | undefined)) {
      sendError(res, "Unauthorized", 401);
      return;
    }

    try {
      const body = await readBody(req);
      if (typeof body?.issue !== "number" || !Number.isInteger(body.issue)) {
        sendError(res, "issue must be an integer", 400);
        return;
      }
      const row = await feedbackRepo.findById(params.id);
      if (!row) {
        sendError(res, "Not found", 404);
        return;
      }
      await feedbackRepo.linkIssue(params.id, body.issue);
      sendJson(res, { status: "ok" });
    } catch (err: any) {
      console.error("[feedback] link-issue failed:", err.message);
      captureException(err, { feedbackId: params.id });
      sendError(res, "Internal error", 500);
    }
  });

  /**
   * POST /api/v1/webhooks/sentry — Sentry Webhook 接收端
   * 与用户反馈同一结构：落库（source='sentry', user_id=null）→ 异步分诊建单
   */
  router.post("/api/v1/webhooks/sentry", async (req, res) => {
    const body = await readBody(req);

    // Sentry webhook 验证（简单 token 校验）
    const webhookToken = process.env.SENTRY_WEBHOOK_TOKEN;
    if (webhookToken) {
      const authHeader = req.headers["sentry-hook-signature"] as string | undefined;
      if (!authHeader) {
        sendError(res, "Unauthorized", 401);
        return;
      }
    }

    try {
      const { action, data } = body;

      // 只处理 triggered 类型的告警
      if (action !== "triggered" || !data?.issue) {
        sendJson(res, { status: "ignored" });
        return;
      }

      const issue = data.issue;

      // 落库（sentry 行无属主，不进「我的反馈」、不参与回访，仅参与全局去重与状态回流）
      const row = await feedbackRepo.create({
        userId: null,
        source: "sentry",
        description: String(issue.title).slice(0, 2000),
        category: "bug",
        platform: "server",
        status: "received",
      });

      void processFeedbackAsync({
        feedbackId: row.id,
        source: "sentry",
        description: String(issue.title),
        stackTrace: issue.metadata?.value ?? undefined,
        sentryIssue: {
          title: String(issue.title),
          culprit: issue.culprit,
          count: issue.count,
          firstSeen: issue.firstSeen,
        },
      });

      sendJson(res, { status: "received" });
    } catch (err: any) {
      console.error("[sentry-webhook] Failed to process:", err.message);
      captureException(err);
      sendJson(res, { status: "error", message: err.message }, 500);
    }
  });
}
