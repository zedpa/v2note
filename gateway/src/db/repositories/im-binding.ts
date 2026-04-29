/**
 * im_bindings 表 — IM 平台绑定关系
 * spec: im-gateway.md 数据模型
 */

import { query, queryOne, execute } from "../pool.js";
import type { IMBinding } from "../../im/types.js";

/** 根据 platform + platformUid 查找绑定 */
export async function findByPlatformUid(
  platform: string,
  platformUid: string,
): Promise<IMBinding | null> {
  return queryOne<IMBinding>(
    `SELECT * FROM im_bindings WHERE platform = $1 AND platform_uid = $2`,
    [platform, platformUid],
  );
}

/** 查询用户所有绑定 */
export async function findByUser(userId: string): Promise<IMBinding[]> {
  return query<IMBinding>(
    `SELECT * FROM im_bindings WHERE user_id = $1 ORDER BY bound_at DESC`,
    [userId],
  );
}

/** 查询用户某个平台的绑定 */
export async function findByUserAndPlatform(
  userId: string,
  platform: string,
): Promise<IMBinding | null> {
  return queryOne<IMBinding>(
    `SELECT * FROM im_bindings WHERE user_id = $1 AND platform = $2`,
    [userId, platform],
  );
}

/** 创建绑定 */
export async function create(params: {
  user_id: string;
  platform: string;
  platform_uid: string;
  platform_chat_id?: string;
}): Promise<IMBinding> {
  const rows = await query<IMBinding>(
    `INSERT INTO im_bindings (user_id, platform, platform_uid, platform_chat_id)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [params.user_id, params.platform, params.platform_uid, params.platform_chat_id ?? null],
  );
  return rows[0];
}

/** 删除用户某个平台的绑定，返回被删除的绑定（用于通知 Bot） */
export async function deleteByUserAndPlatform(
  userId: string,
  platform: string,
): Promise<IMBinding | null> {
  const rows = await query<IMBinding>(
    `DELETE FROM im_bindings WHERE user_id = $1 AND platform = $2 RETURNING *`,
    [userId, platform],
  );
  return rows[0] ?? null;
}
