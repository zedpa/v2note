/**
 * feedback CRUD — 反馈闭环持久化
 * spec: feedback-loop.md 接口约定 / 数据模型（migration 078）
 *
 * 身份统一由 user_id 承载；去重基于 title_embedding 全局相似度（最近 100 条）。
 */

import { query, queryOne, execute } from "../pool.js";

// ── Types ──

export type FeedbackStatus =
  | "received"
  | "duplicate"
  | "fixing"
  | "fixed_pending_release"
  | "awaiting_confirm"
  | "closed"
  | "reopened";

export type FeedbackCloseReason = "user_confirmed" | "timeout" | "wontfix" | "manual";

export interface Feedback {
  id: string;
  user_id: string | null;              // sentry 来源为 null
  source: "in-app" | "sentry";
  description: string;
  category: string;
  platform: string | null;
  title: string | null;
  severity: string | null;
  domain: string | null;
  status: FeedbackStatus;
  close_reason: FeedbackCloseReason | null;
  github_issue: number | null;
  duplicate_of: string | null;
  fix_version: string | null;
  status_at: string;
  created_at: string;
  updated_at: string;
}

export interface CreateFeedbackInput {
  userId: string | null;               // sentry 来源传 null
  source?: "in-app" | "sentry";
  description: string;
  category?: string;
  platform?: string | null;
  title?: string | null;
  embedding?: number[] | null;
  severity?: string | null;
  domain?: string | null;
  status?: FeedbackStatus;
  duplicateOf?: string | null;
  githubIssue?: number | null;
}

export interface UpdateStatusOptions {
  closeReason?: FeedbackCloseReason | null;
  fixVersion?: string | null;
  /** 指定状态进入时间（默认 now()）；webhook 回流时用事件时间戳 */
  statusAt?: string;
  /** 乱序收敛守卫：仅当当前 status_at <= 该时间戳才更新 */
  onlyIfStatusAtLte?: string;
  /** 并发守卫：仅当当前仍处于该状态才更新（防双击/竞态） */
  onlyIfStatus?: FeedbackStatus;
}

// ── Read ──

/** 当前用户的反馈列表（按提交时间倒序） */
export async function findByUser(userId: string, limit = 100): Promise<Feedback[]> {
  return query<Feedback>(
    `SELECT id, user_id, description, category, platform, title, severity, domain,
            status, close_reason, github_issue, duplicate_of, fix_version,
            status_at, created_at, updated_at
       FROM feedback WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit],
  );
}

/** 按 id 查询 */
export async function findById(id: string): Promise<Feedback | null> {
  return queryOne<Feedback>(`SELECT * FROM feedback WHERE id = $1`, [id]);
}

/** 按 GitHub issue number 查询所有关联行（含并入的重复条目） */
export async function findByIssue(issueNumber: number): Promise<Feedback[]> {
  return query<Feedback>(`SELECT * FROM feedback WHERE github_issue = $1`, [issueNumber]);
}

export interface SimilarFeedbackMatch {
  id: string;
  github_issue: number | null;
  similarity: number;
}

/**
 * 全局去重：在最近 100 条带嵌入的反馈中找最相似的一条。
 * 返回 null 表示无可比对数据。相似度阈值判断由调用方负责。
 */
export async function findSimilarByEmbedding(
  embedding: number[],
): Promise<SimilarFeedbackMatch | null> {
  const vec = `[${embedding.join(",")}]`;
  return queryOne<SimilarFeedbackMatch>(
    `SELECT id, github_issue,
            1 - (title_embedding <=> $1::vector) AS similarity
       FROM (
         SELECT id, github_issue, title_embedding
           FROM feedback
          WHERE title_embedding IS NOT NULL
          ORDER BY created_at DESC
          LIMIT 100
       ) recent
      ORDER BY title_embedding <=> $1::vector
      LIMIT 1`,
    [vec],
  );
}

// ── Write ──

/** 创建反馈（提交即落库；sentry 来源 userId=null） */
export async function create(input: CreateFeedbackInput): Promise<Feedback> {
  const vec = input.embedding ? `[${input.embedding.join(",")}]` : null;
  const row = await queryOne<Feedback>(
    `INSERT INTO feedback
       (user_id, source, description, category, platform, title, title_embedding,
        severity, domain, status, duplicate_of, github_issue)
     VALUES ($1, $2, $3, $4, $5, $6, $7::vector, $8, $9, $10, $11, $12)
     RETURNING *`,
    [
      input.userId,
      input.source ?? "in-app",
      input.description,
      input.category ?? "bug",
      input.platform ?? null,
      input.title ?? null,
      vec,
      input.severity ?? null,
      input.domain ?? null,
      input.status ?? "received",
      input.duplicateOf ?? null,
      input.githubIssue ?? null,
    ],
  );
  return row!;
}

/**
 * 状态迁移。返回是否实际更新（乱序守卫不通过时返回 false）。
 * close_reason：转入 closed 时传原因；转入非 closed 状态时必须传 null 清除。
 */
export async function updateStatus(
  id: string,
  status: FeedbackStatus,
  opts: UpdateStatusOptions = {},
): Promise<boolean> {
  const affected = await execute(
    `UPDATE feedback
        SET status = $2,
            close_reason = $3,
            fix_version = COALESCE($4, fix_version),
            status_at = COALESCE($5::timestamptz, now()),
            updated_at = now()
      WHERE id = $1
        AND ($6::timestamptz IS NULL OR status_at <= $6::timestamptz)
        AND ($7::text IS NULL OR status = $7)`,
    [
      id,
      status,
      opts.closeReason ?? null,
      opts.fixVersion ?? null,
      opts.statusAt ?? null,
      opts.onlyIfStatusAtLte ?? null,
      opts.onlyIfStatus ?? null,
    ],
  );
  return affected > 0;
}

/**
 * 补关联 GitHub issue number，并级联到 duplicate_of 指向本行的重复条目
 * （否则补关联场景下重复条目的用户收不到状态回流与回访）。
 */
export async function linkIssue(id: string, issueNumber: number): Promise<void> {
  await execute(
    `UPDATE feedback SET github_issue = $2, updated_at = now() WHERE id = $1`,
    [id, issueNumber],
  );
  await execute(
    `UPDATE feedback SET github_issue = $2, updated_at = now()
      WHERE duplicate_of = $1 AND github_issue IS NULL`,
    [id, issueNumber],
  );
}

export interface TriageFields {
  title: string;
  embedding: number[] | null;
  severity: string;
  domain: string;
}

function toVectorLiteral(embedding: number[] | null): string | null {
  return embedding ? `[${embedding.join(",")}]` : null;
}

/** 异步管线：分诊完成后回填标题/嵌入/严重度/模块域（状态保持 received，待建单后推进） */
export async function applyTriageResult(id: string, fields: TriageFields): Promise<void> {
  await execute(
    `UPDATE feedback
        SET title = $2, title_embedding = $3::vector, severity = $4, domain = $5,
            updated_at = now()
      WHERE id = $1`,
    [id, fields.title, toVectorLiteral(fields.embedding), fields.severity, fields.domain],
  );
}

/**
 * 异步管线：识别为重复 → 标记 duplicate 并指向原条目（记录同一 issue，状态跟随回流）。
 * 状态守卫 `AND status = 'received'`：异步分诊与外部状态机（webhook/发布登记）存在竞态，
 * 若反馈已被推进（fixing/fixed_pending_release/awaiting_confirm/closed），不得回退为 duplicate，
 * 否则会打断修复回流（如 release 的 advanceFixedPendingRelease 匹配不到 → 漏发回访通知）。
 * 返回是否实际更新（false 表示已推进，跳过去重标记）。
 */
export async function markDuplicate(
  id: string,
  fields: TriageFields & { duplicateOf: string; githubIssue: number | null },
): Promise<boolean> {
  const affected = await execute(
    `UPDATE feedback
        SET status = 'duplicate', duplicate_of = $2,
            github_issue = COALESCE(github_issue, $3),
            title = $4, title_embedding = $5::vector, severity = $6, domain = $7,
            status_at = now(), updated_at = now()
      WHERE id = $1 AND status = 'received'`,
    [
      id,
      fields.duplicateOf,
      fields.githubIssue,
      fields.title,
      toVectorLiteral(fields.embedding),
      fields.severity,
      fields.domain,
    ],
  );
  return affected > 0;
}

/**
 * 发布登记：把所有 fixed_pending_release 的 bug 类反馈推进到 awaiting_confirm。
 * sentry 行（user_id 为 null）不进入回访流。
 * 幂等——已推进的行不再匹配 WHERE，同版本重复登记不会重复返回。
 * 返回被推进的行（用于发回访通知）。
 */
export async function advanceFixedPendingRelease(version: string): Promise<Feedback[]> {
  return query<Feedback>(
    `UPDATE feedback
        SET status = 'awaiting_confirm', fix_version = $1,
            status_at = now(), updated_at = now()
      WHERE status = 'fixed_pending_release' AND category = 'bug'
        AND user_id IS NOT NULL
      RETURNING *`,
    [version],
  );
}
