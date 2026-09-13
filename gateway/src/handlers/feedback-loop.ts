/**
 * 反馈闭环 — 状态回流 / 发布登记 / 用户确认 核心业务逻辑
 * spec: feedback-loop.md 场景 2.x / 3.x / 4.x
 *
 * 状态机：
 *   received ──分诊+建 issue──→ fixing ──closed(completed)──→ fixed_pending_release
 *   fixed_pending_release ──发布登记──→ awaiting_confirm ──已解决──→ closed(user_confirmed)
 *     ├──未解决──→ reopened（→ 重新走修复流程）
 *     └──14 天超时──→ closed(timeout)
 *   closed(not_planned) → closed(wontfix)；非 bug 类 closed → closed(manual)
 *   issue reopened（fixing 之外任意状态）→ fixing
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import * as feedbackRepo from "../db/repositories/feedback.js";
import type { FeedbackStatus, FeedbackCloseReason } from "../db/repositories/feedback.js";
import * as notificationRepo from "../db/repositories/notification.js";
import { addIssueComment, closeIssue, reopenIssue, createGitHubIssue } from "../lib/github.js";
import { triageReport, checkDuplicate, type TriageInput } from "./triage.js";
import { captureException } from "../lib/sentry.js";
import { getProactiveEngine } from "../proactive/engine.js";
import { now as tzNow } from "../lib/tz.js";

// ── 环境变量降级 ──
// 未配置 secret/token 时：非 production 接受 E2E 默认值，production 拒绝服务。

export function getWebhookSecret(): string | null {
  const configured = process.env.GITHUB_WEBHOOK_SECRET;
  if (configured) return configured;
  return process.env.NODE_ENV === "production" ? null : "e2e-webhook-secret";
}

/** 内部端点鉴权（INTERNAL_API_TOKEN，非用户 JWT），timing-safe 比较 */
export function checkInternalToken(authHeader: string | undefined): boolean {
  const configured = process.env.INTERNAL_API_TOKEN;
  const token = configured ?? (process.env.NODE_ENV === "production" ? null : "e2e-internal-token");
  if (!token || !authHeader) return false;
  const a = Buffer.from(authHeader);
  const b = Buffer.from(`Bearer ${token}`);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** 非 production 缺配置时打 WARN（启动时调用一次）；production 缺失由端点拒绝，不在此告警 */
export function warnIfInsecureDefaults(): void {
  if (process.env.NODE_ENV === "production") return;
  if (!process.env.GITHUB_WEBHOOK_SECRET) {
    console.warn("[feedback] GITHUB_WEBHOOK_SECRET 未配置，webhook 使用 e2e 默认 secret（仅限非生产环境）");
  }
  if (!process.env.INTERNAL_API_TOKEN) {
    console.warn("[feedback] INTERNAL_API_TOKEN 未配置，内部端点使用 e2e 默认 token（仅限非生产环境）");
  }
}

// ── webhook 签名校验 ──

/** 校验 X-Hub-Signature-256：HMAC-SHA256(rawBody, secret) */
export function verifyGitHubSignature(
  rawBody: string,
  signature: string | undefined,
  secret: string,
): boolean {
  if (!signature || !signature.startsWith("sha256=")) return false;
  const expected =
    "sha256=" + createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// ── 状态机：issue 事件 → 目标状态（纯函数） ──

export interface IssueEvent {
  action: "closed" | "reopened";
  stateReason: string | null;
  /** 事件携带的时间戳（ISO 8601 带 Z），用于乱序收敛 */
  eventAt: string;
}

export interface StatusTransition {
  status: FeedbackStatus;
  closeReason: FeedbackCloseReason | null;
}

/**
 * 根据反馈行当前状态 + issue 事件计算目标状态。
 * 返回 null 表示不迁移（幂等/乱序/无意义事件）。
 */
export function resolveIssueTransition(
  row: { status: string; category: string; status_at: string },
  event: IssueEvent,
): StatusTransition | null {
  // 乱序收敛：旧事件不覆盖新状态（相等允许 → 重复投递幂等）
  if (new Date(event.eventAt).getTime() < new Date(row.status_at).getTime()) {
    return null;
  }

  if (event.action === "reopened") {
    // fixing 之外任意状态 → 重新走修复流程
    if (row.status === "fixing") return null;
    return { status: "fixing", closeReason: null };
  }

  // closed 事件
  // 已关闭不再迁移——防止用户确认后网关主动 closeIssue 的 webhook 回显把状态拉回
  if (row.status === "closed") return null;

  if (event.stateReason === "not_planned") {
    return { status: "closed", closeReason: "wontfix" };
  }

  // completed
  if (row.category !== "bug") {
    // 非 bug 类：Issue 关闭后直接关闭，人工在 Issue 跟进，不发回访
    return { status: "closed", closeReason: "manual" };
  }

  // bug 类：仅受理中/重复状态推进到待发版；awaiting_confirm/fixed_pending_release 不回退
  if (["received", "fixing", "reopened", "duplicate"].includes(row.status)) {
    return { status: "fixed_pending_release", closeReason: null };
  }
  return null;
}

/** 应用 issue 事件到所有关联反馈行（含并入的重复条目） */
export async function applyIssueEvent(
  issueNumber: number,
  event: IssueEvent,
): Promise<{ updated: number }> {
  const rows = await feedbackRepo.findByIssue(issueNumber);
  if (rows.length === 0) {
    console.log(`[feedback] webhook: no feedback linked to issue #${issueNumber}, ignored`);
    return { updated: 0 };
  }

  let updated = 0;
  for (const row of rows) {
    const transition = resolveIssueTransition(row, event);
    if (!transition) continue;
    const ok = await feedbackRepo.updateStatus(row.id, transition.status, {
      closeReason: transition.closeReason,
      statusAt: event.eventAt,
      onlyIfStatusAtLte: event.eventAt,
    });
    if (ok) updated++;
  }
  return { updated };
}

// ── webhook 入口（签名校验 + 事件分发） ──

export interface WebhookResult {
  httpStatus: number;
  body: Record<string, any>;
}

export async function handleGitHubWebhook(input: {
  rawBody: string;
  signature: string | undefined;
  event: string | undefined;
}): Promise<WebhookResult> {
  const secret = getWebhookSecret();
  if (!secret) {
    return { httpStatus: 503, body: { error: "webhook not configured" } };
  }
  if (!verifyGitHubSignature(input.rawBody, input.signature, secret)) {
    return { httpStatus: 401, body: { error: "invalid signature" } };
  }

  if (input.event !== "issues") {
    return { httpStatus: 200, body: { status: "ignored" } };
  }

  let payload: any;
  try {
    payload = JSON.parse(input.rawBody);
  } catch {
    return { httpStatus: 400, body: { error: "invalid json" } };
  }

  const action = payload?.action;
  if (action !== "closed" && action !== "reopened") {
    return { httpStatus: 200, body: { status: "ignored" } };
  }

  const issueNumber = payload?.issue?.number;
  if (typeof issueNumber !== "number") {
    return { httpStatus: 200, body: { status: "ignored" } };
  }

  // 事件时间戳：closed 用 closed_at，reopened 用 updated_at，兜底当前时间
  const eventAt: string =
    (action === "closed" ? payload.issue?.closed_at : null) ??
    payload.issue?.updated_at ??
    tzNow().toISOString();

  const result = await applyIssueEvent(issueNumber, {
    action,
    stateReason: payload.issue?.state_reason ?? null,
    eventAt,
  });
  return { httpStatus: 200, body: { status: "ok", updated: result.updated } };
}

// ── 发布登记（场景 2.1/2.2） ──

/**
 * 登记新版本发布：把 fixed_pending_release 的 bug 类反馈推进到 awaiting_confirm，
 * 并给每个提交者发回访通知（写 notification 表 + WS 实时推送；离线用户由通知中心拉取兜底）。
 * 幂等：同版本重复登记时行状态已推进，不再匹配，不重复通知。
 * 单条失败不中断整体（failed 计数）。
 */
export async function registerRelease(
  version: string,
): Promise<{ advanced: number; notified: number; failed: number }> {
  const rows = await feedbackRepo.advanceFixedPendingRelease(version);
  const engine = getProactiveEngine();

  let notified = 0;
  let failed = 0;
  for (const row of rows) {
    // sentry 行（user_id=null）不参与回访
    if (!row.user_id) continue;
    try {
      const title = row.title ?? row.description.slice(0, 30);
      const body = `你反馈的《${title}》已在 ${version} 中修复，问题是否已解决？`;
      await notificationRepo.create({
        userId: row.user_id,
        type: "feedback_fixed",
        title: "你反馈的问题已修复",
        body,
      });
      // 在线用户实时推送；离线返回 false 不视为失败（通知中心拉取兜底）
      engine.sendToUser(row.user_id, {
        type: "notification.push",
        payload: { type: "feedback_fixed", title: "你反馈的问题已修复", body },
      });
      notified++;
    } catch (err: any) {
      failed++;
      console.warn(`[feedback] release notify failed for feedback ${row.id}: ${err.message}`);
    }
  }
  return { advanced: rows.length, notified, failed };
}

// ── 用户确认（场景 3.1/3.2） ──

export interface ConfirmResult {
  ok: boolean;
  httpStatus: number;
  body: Record<string, any>;
}

/**
 * 用户确认修复结果。
 * - resolved=true → closed(user_confirmed)，Issue 追加确认评论并关闭
 * - resolved=false → reopened（展示「处理中」），Issue 重开并追加补充说明
 * - 已不处于 awaiting_confirm → 幂等返回当前状态
 * - :id 不属于当前用户 → 404（不泄露存在性）
 */
export async function confirmFeedback(
  id: string,
  userId: string,
  resolved: boolean,
  note?: string,
): Promise<ConfirmResult> {
  const row = await feedbackRepo.findById(id);
  if (!row || row.user_id !== userId) {
    return { ok: false, httpStatus: 404, body: { error: "Not found" } };
  }

  if (row.status !== "awaiting_confirm") {
    return { ok: true, httpStatus: 200, body: { status: row.status, idempotent: true } };
  }

  if (resolved) {
    // 并发守卫：仅当仍处于 awaiting_confirm 才更新（防双击 + 与 auto-close 竞态）
    const ok = await feedbackRepo.updateStatus(id, "closed", {
      closeReason: "user_confirmed",
      onlyIfStatus: "awaiting_confirm",
    });
    if (!ok) {
      const current = await feedbackRepo.findById(id);
      return { ok: true, httpStatus: 200, body: { status: current?.status ?? "closed", idempotent: true } };
    }
    if (row.github_issue != null) {
      await addIssueComment(row.github_issue, "✅ 用户确认已修复，关闭 Issue。");
      await closeIssue(row.github_issue);
    }
    return { ok: true, httpStatus: 200, body: { status: "closed" } };
  }

  const ok = await feedbackRepo.updateStatus(id, "reopened", {
    closeReason: null,
    onlyIfStatus: "awaiting_confirm",
  });
  if (!ok) {
    const current = await feedbackRepo.findById(id);
    return { ok: true, httpStatus: 200, body: { status: current?.status ?? "reopened", idempotent: true } };
  }
  if (row.github_issue != null) {
    await reopenIssue(row.github_issue);
    if (note) {
      await addIssueComment(row.github_issue, `**用户反馈问题未解决：**\n\n> ${note}`);
    }
  }
  return { ok: true, httpStatus: 200, body: { status: "reopened" } };
}

// ── 提交异步管线（场景 1.2/1.3：落库即返回，分诊/去重/建单后台执行） ──

export interface AsyncFeedbackPipelineInput {
  feedbackId: string;
  source: "in-app" | "sentry";
  description: string;
  platform?: string;
  screenshot?: string;
  stackTrace?: string;
  /** in-app 来源的用户 id（issue body 元信息） */
  userId?: string;
  /** sentry 来源的原始告警数据 */
  sentryIssue?: { title: string; culprit?: string; count?: number; firstSeen?: string };
}

/**
 * 异步处理已落库的反馈：AI 分诊 → 全局去重 → GitHub 建单 → 状态推进。
 * 任何一步失败都不抛出（路由已响应）；行保持 received 可后续补偿。
 */
export async function processFeedbackAsync(input: AsyncFeedbackPipelineInput): Promise<void> {
  try {
    const triageInput: TriageInput = {
      source: input.source,
      rawContent: input.description,
      platform: input.platform ?? "unknown",
      screenshot: input.screenshot,
      stackTrace: input.stackTrace,
    };

    const triage = await triageReport(triageInput);
    const dup = await checkDuplicate(triage.title);

    if (dup.isDuplicate && dup.similarFeedbackId) {
      // 重复 → 标记 duplicate 指向原条目，并在已有 Issue 上追加评论
      await feedbackRepo.markDuplicate(input.feedbackId, {
        duplicateOf: dup.similarFeedbackId,
        githubIssue: dup.similarIssue ?? null,
        title: triage.title,
        embedding: dup.embedding,
        severity: triage.severity,
        domain: triage.domain,
      });
      if (dup.similarIssue != null) {
        const tag = input.source === "sentry" ? "Sentry 告警" : "用户反馈";
        await addIssueComment(
          dup.similarIssue,
          `**${tag}（疑似重复）**\n\n> ${input.description.slice(0, 1000)}\n\n_自动标记为疑似重复_`,
        );
      }
      return;
    }

    // 非重复 → 回填分诊结果
    await feedbackRepo.applyTriageResult(input.feedbackId, {
      title: triage.title,
      embedding: dup.embedding,
      severity: triage.severity,
      domain: triage.domain,
    });

    // 建单失败不阻塞——行保持 received，可事后补关联
    let issue: { number: number } | null = null;
    try {
      issue = await createGitHubIssue({
        title: triage.title,
        body: buildIssueBody(triage, input),
        labels: input.source === "sentry" ? [...triage.labels, "sentry"] : triage.labels,
      });
    } catch (err: any) {
      console.error(`[feedback] issue creation failed for ${input.feedbackId}:`, err.message);
      captureException(err, { feedbackId: input.feedbackId });
    }

    if (issue) {
      await feedbackRepo.linkIssue(input.feedbackId, issue.number);
      await feedbackRepo.updateStatus(input.feedbackId, "fixing", { closeReason: null });
    }
  } catch (err: any) {
    console.error(`[feedback] async pipeline failed for ${input.feedbackId}:`, err.message);
    captureException(err, { feedbackId: input.feedbackId });
  }
}

/** 构造 Issue 正文（in-app 含用户元信息；sentry 含告警上下文） */
function buildIssueBody(
  triage: { body: string; severity: string; domain: string },
  input: AsyncFeedbackPipelineInput,
): string {
  if (input.source === "sentry" && input.sentryIssue) {
    const si = input.sentryIssue;
    return `## Sentry 自动告警\n\n**Error:** ${si.title}\n**Culprit:** ${si.culprit ?? "unknown"}\n**Count:** ${si.count ?? "?"}\n**First Seen:** ${si.firstSeen ?? "?"}\n\n---\n\n${triage.body}\n\n---\n_来源: Sentry Webhook | 自动分诊_`;
  }

  const parts: string[] = [];
  parts.push(triage.body);
  parts.push("\n---\n");
  parts.push("### 元信息");
  parts.push(`- **来源**: ${input.source}`);
  parts.push(`- **平台**: ${input.platform ?? "unknown"}`);
  parts.push(`- **严重度**: ${triage.severity}`);
  parts.push(`- **模块域**: ${triage.domain}`);
  if (input.userId) {
    parts.push(`- **用户 ID**: \`${input.userId.slice(0, 8)}...\``);
  }
  if (input.screenshot) {
    parts.push(`\n### 截图\n![screenshot](${input.screenshot})`);
  }
  if (input.stackTrace) {
    parts.push(`\n### 日志\n<details>\n<summary>展开查看</summary>\n\n\`\`\`\n${input.stackTrace.slice(0, 3000)}\n\`\`\`\n</details>`);
  }
  parts.push("\n---\n_自动创建 by V2Note Triage Agent_");
  return parts.join("\n");
}
