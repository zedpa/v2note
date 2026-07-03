import { queryOne } from "../pool.js";

export interface DailyBriefing {
  id: string;
  user_id: string;
  briefing_date: string;
  briefing_type: string;
  content: any;
  generated_at: string;
}

/** 按用户查询（跨设备共享，简报一律按 user_id 归属） */
export async function findByUserAndDate(
  userId: string,
  date: string,
  type: "morning" | "evening" = "morning",
): Promise<DailyBriefing | null> {
  return queryOne<DailyBriefing>(
    `SELECT * FROM daily_briefing
     WHERE user_id = $1 AND briefing_date = $2 AND briefing_type = $3`,
    [userId, date, type],
  );
}

/**
 * Upsert a briefing —— 按 (user_id, briefing_date, briefing_type) 唯一。
 * ON CONFLICT 目标对应迁移 076 建立的普通 unique 约束（非 partial index）。
 */
export async function upsert(
  userId: string,
  date: string,
  type: "morning" | "evening",
  content: any,
): Promise<DailyBriefing> {
  const row = await queryOne<DailyBriefing>(
    `INSERT INTO daily_briefing (user_id, briefing_date, briefing_type, content)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, briefing_date, briefing_type)
     DO UPDATE SET content = $4, generated_at = now()
     RETURNING *`,
    [userId, date, type, JSON.stringify(content)],
  );
  return row!;
}

/**
 * Check if a fresh cached briefing exists (within TTL hours). 按 user_id 查。
 */
export async function findFresh(
  userId: string,
  date: string,
  type: "morning" | "evening",
  ttlHours: number = 2,
): Promise<DailyBriefing | null> {
  return queryOne<DailyBriefing>(
    `SELECT * FROM daily_briefing
     WHERE user_id = $1 AND briefing_date = $2 AND briefing_type = $3
     AND generated_at > now() - interval '1 hour' * $4`,
    [userId, date, type, ttlHours],
  );
}
