/**
 * im_binding_codes 表 — 绑定码（仅服务端访问）
 * spec: im-gateway.md 数据模型
 */

import { query, queryOne, execute } from "../pool.js";
import type { IMBindingCode } from "../../im/types.js";

/** 根据 code 查找未使用且未过期的绑定码 */
export async function findValidCode(code: string): Promise<IMBindingCode | null> {
  return queryOne<IMBindingCode>(
    `SELECT * FROM im_binding_codes
     WHERE code = $1 AND used = false AND expires_at > now()`,
    [code],
  );
}

/** 创建绑定码 */
export async function create(params: {
  user_id: string;
  platform: string;
  code: string;
  expires_at: Date;
}): Promise<IMBindingCode> {
  const rows = await query<IMBindingCode>(
    `INSERT INTO im_binding_codes (user_id, platform, code, expires_at)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [params.user_id, params.platform, params.code, params.expires_at.toISOString()],
  );
  return rows[0];
}

/** 原子标记绑定码为已使用，返回是否成功（防并发消费） */
export async function markUsed(codeId: string): Promise<boolean> {
  const rows = await query<IMBindingCode>(
    `UPDATE im_binding_codes SET used = true WHERE id = $1 AND used = false RETURNING *`,
    [codeId],
  );
  return rows.length > 0;
}

/** 作废用户某个平台的所有未使用绑定码（生成新码前调用） */
export async function invalidateUserCodes(
  userId: string,
  platform: string,
): Promise<void> {
  await execute(
    `UPDATE im_binding_codes SET used = true WHERE user_id = $1 AND platform = $2 AND used = false`,
    [userId, platform],
  );
}
