/**
 * notification CRUD — 通知持久化
 *
 * device_id 已废弃：身份统一由 user_id 承载（fix-todo-device-id-residual）。
 * 创建不再写 device_id；查询/去重一律以 user_id 为键。
 */

import { query, queryOne, execute } from "../pool.js";

// ── Types ──

export interface Notification {
  id: string;
  device_id: string | null;
  user_id: string | null;
  type: string;
  title: string | null;
  body: string | null;
  read: boolean;
  created_at: string;
}

export interface CreateNotificationInput {
  userId?: string | null;
  type: string;
  title?: string | null;
  body?: string | null;
}

// ── Read ──

/** 按用户查询最近通知 */
export async function findByUser(userId: string, limit = 50): Promise<Notification[]> {
  return query<Notification>(
    `SELECT * FROM notification WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit],
  );
}

/** 查询未读数量（按用户，跨设备） */
export async function countUnreadByUser(userId: string): Promise<number> {
  const row = await queryOne<{ cnt: string }>(
    `SELECT COUNT(*) as cnt FROM notification WHERE user_id = $1 AND read = false`,
    [userId],
  );
  return parseInt(row?.cnt ?? "0", 10);
}

/** 检查今天是否已发过指定类型的通知（按用户去重） */
export async function hasTodayNotification(
  type: string,
  userId?: string | null,
): Promise<boolean> {
  if (!userId) return false;
  const row = await queryOne<{ cnt: string }>(
    `SELECT COUNT(*) as cnt FROM notification
     WHERE user_id = $1 AND type = $2 AND created_at::date = CURRENT_DATE`,
    [userId, type],
  );
  return parseInt(row?.cnt ?? "0", 10) > 0;
}

// ── Write ──

/** 创建通知 */
export async function create(input: CreateNotificationInput): Promise<Notification> {
  const row = await queryOne<Notification>(
    `INSERT INTO notification (user_id, type, title, body)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [
      input.userId ?? null,
      input.type,
      input.title ?? null,
      input.body ?? null,
    ],
  );
  return row!;
}

/** 标记单条已读 */
export async function markRead(id: string): Promise<void> {
  await execute(`UPDATE notification SET read = true WHERE id = $1`, [id]);
}

/** 标记用户所有通知已读（跨设备） */
export async function markAllReadByUser(userId: string): Promise<void> {
  await execute(
    `UPDATE notification SET read = true WHERE user_id = $1 AND read = false`,
    [userId],
  );
}
