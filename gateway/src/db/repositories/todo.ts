import { query, queryOne, execute } from "../pool.js";
import type { Queryable } from "../pool.js";
import { getEmbedding, cosineSimilarity } from "../../memory/embeddings.js";
import { daysAgo } from "../../lib/tz.js";

export interface Todo {
  id: string;
  record_id: string;
  text: string;
  done: boolean;
  estimated_minutes: number | null;
  scheduled_start: string | null;
  scheduled_end: string | null;
  priority: number;
  completed_at: string | null;
  created_at: string;
  updated_at?: string;
  category?: string;
  user_id?: string | null;
  device_id?: string | null;
  relay_meta?: {
    source_person?: string;
    target_person?: string;
    context?: string;
    direction?: "outgoing" | "incoming";
  };
  impact?: number;
  ai_actionable?: boolean;
  ai_action_plan?: string[];
  parent_id?: string | null;
  subtask_count?: number;
  subtask_done_count?: number;
  /** 层级：0=行动, 1=目标, 2=项目（DB DEFAULT 0） */
  level?: number;
  /** 关联的 Wiki Page（level>=1 时使用，认知 Wiki 模式） */
  wiki_page_id?: string | null;
  /** 状态（level>=1 时使用）：active/paused/completed/abandoned/progressing/blocked/suggested/dismissed（DB DEFAULT 'active'） */
  status?: string;
  /** 父目标名称（JOIN 得到，非 DB 列） */
  goal_title?: string | null;

  // ── 提醒字段（048 migration）──
  reminder_at?: string | null;
  reminder_before?: number | null;
  reminder_types?: string[] | null;
  reminder_sent?: boolean;

  // ── 周期字段（048 migration）──
  recurrence_rule?: string | null;
  recurrence_end?: string | null;
  recurrence_parent_id?: string | null;

  // ── 日历同步（048 migration，v2 实现）──
  calendar_event_id?: string | null;
  calendar_synced_at?: string | null;
}

/** @deprecated 使用 findByUser 替代。deviceId 身份体系已废弃。 */
export async function findByDevice(deviceId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT t.*,
            COALESCE(sc.cnt, 0)::int AS subtask_count,
            COALESCE(sc.done_cnt, 0)::int AS subtask_done_count,
            p.text AS goal_title
     FROM todo t
     LEFT JOIN record r ON r.id = t.record_id
     LEFT JOIN todo p ON p.id = t.parent_id AND p.level >= 1
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS cnt, COUNT(*) FILTER (WHERE done)::int AS done_cnt
       FROM todo sub WHERE sub.parent_id = t.id
     ) sc ON true
     WHERE (r.device_id = $1 OR t.device_id = $1) AND (t.parent_id IS NULL OR p.id IS NOT NULL)
     ORDER BY t.created_at DESC`,
    [deviceId],
  );
}

export async function findByUser(userId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT t.*,
            COALESCE(sc.cnt, 0)::int AS subtask_count,
            COALESCE(sc.done_cnt, 0)::int AS subtask_done_count,
            p.text AS goal_title
     FROM todo t
     LEFT JOIN record r ON r.id = t.record_id
     LEFT JOIN todo p ON p.id = t.parent_id AND p.level >= 1
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS cnt, COUNT(*) FILTER (WHERE done)::int AS done_cnt
       FROM todo sub WHERE sub.parent_id = t.id
     ) sc ON true
     WHERE (r.user_id = $1 OR t.user_id = $1) AND (t.parent_id IS NULL OR p.id IS NOT NULL)
     ORDER BY t.created_at DESC`,
    [userId],
  );
}

export async function findPendingByUser(userId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT t.* FROM todo t
     JOIN record r ON r.id = t.record_id
     WHERE r.user_id = $1 AND t.done = false
     ORDER BY t.created_at ASC`,
    [userId],
  );
}

/** 查询用户在指定日期范围内完成的待办（按 completed_at 过滤） */
export async function findCompletedByUserInRange(
  userId: string,
  start: string,
  end: string,
): Promise<Todo[]> {
  return query<Todo>(
    `SELECT t.* FROM todo t
     JOIN record r ON r.id = t.record_id
     WHERE r.user_id = $1 AND t.done = true
       AND t.completed_at >= $2 AND t.completed_at <= $3
     ORDER BY t.completed_at ASC`,
    [userId, start, end],
  );
}

/** 查询设备在指定日期范围内完成的待办（按 completed_at 过滤） */
export async function findCompletedByDeviceInRange(
  deviceId: string,
  start: string,
  end: string,
): Promise<Todo[]> {
  return query<Todo>(
    `SELECT t.* FROM todo t
     JOIN record r ON r.id = t.record_id
     WHERE r.device_id = $1 AND t.done = true
       AND t.completed_at >= $2 AND t.completed_at <= $3
     ORDER BY t.completed_at ASC`,
    [deviceId, start, end],
  );
}

export async function findByGoalId(goalId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT * FROM todo WHERE goal_id = $1 ORDER BY created_at`,
    [goalId],
  );
}

export async function findByRecordId(recordId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT * FROM todo WHERE record_id = $1 ORDER BY created_at`,
    [recordId],
  );
}

export async function create(fields: {
  record_id?: string | null;
  text: string;
  done?: boolean;
  impact?: number;
  goal_id?: string;
  scheduled_start?: string;
  scheduled_end?: string;
  estimated_minutes?: number;
  user_id?: string;
  device_id?: string;
  parent_id?: string;
  level?: number;
  status?: string;
  priority?: number;
  // 提醒
  reminder_at?: string;
  reminder_before?: number;
  reminder_types?: string[];
  // 周期
  recurrence_rule?: string;
  recurrence_end?: string;
  recurrence_parent_id?: string;
  // wiki page 关联
  wiki_page_id?: string;
  // 分类
  category?: string;
}, client?: Queryable): Promise<Todo> {
  const cols = ["text", "done"];
  const vals: any[] = [fields.text, fields.done ?? false];

  const optionals: Array<[string, any]> = [
    ["record_id", fields.record_id],
    ["impact", fields.impact],
    ["goal_id", fields.goal_id],
    ["scheduled_start", fields.scheduled_start],
    ["scheduled_end", fields.scheduled_end],
    ["estimated_minutes", fields.estimated_minutes],
    ["user_id", fields.user_id],
    ["device_id", fields.device_id],
    ["parent_id", fields.parent_id],
    ["level", fields.level],
    ["status", fields.status],
    ["priority", fields.priority],
    ["reminder_at", fields.reminder_at],
    ["reminder_before", fields.reminder_before],
    ["reminder_types", fields.reminder_types],
    ["recurrence_rule", fields.recurrence_rule],
    ["recurrence_end", fields.recurrence_end],
    ["recurrence_parent_id", fields.recurrence_parent_id],
    ["wiki_page_id", fields.wiki_page_id],
    ["category", fields.category],
  ];
  for (const [col, val] of optionals) {
    if (val !== undefined && val !== null) {
      cols.push(col);
      vals.push(val);
    }
  }

  const placeholders = vals.map((_, idx) => `$${idx + 1}`).join(", ");
  const row = await queryOne<Todo>(
    `INSERT INTO todo (${cols.join(", ")}) VALUES (${placeholders}) RETURNING *`,
    vals,
    client,
  );
  return row!;
}

export async function createMany(
  items: Array<{ record_id: string; text: string; done?: boolean }>,
): Promise<void> {
  if (items.length === 0) return;
  const values: string[] = [];
  const params: any[] = [];
  let i = 1;
  for (const item of items) {
    values.push(`($${i++}, $${i++}, $${i++})`);
    params.push(item.record_id, item.text, item.done ?? false);
  }
  await execute(
    `INSERT INTO todo (record_id, text, done) VALUES ${values.join(", ")}`,
    params,
  );
}

interface TodoUpdate {
  text?: string;
  done?: boolean;
  estimated_minutes?: number | null;
  scheduled_start?: string | null;
  scheduled_end?: string | null;
  priority?: number;
  impact?: number;
  ai_actionable?: boolean;
  ai_action_plan?: string[] | null;
  goal_id?: string | null;
  level?: number;
  status?: string;
  reminder_at?: string | null;
  reminder_before?: number | null;
  reminder_types?: string[] | null;
  reminder_sent?: boolean;
  recurrence_rule?: string | null;
  recurrence_end?: string | null;
  recurrence_parent_id?: string | null;
  wiki_page_id?: string | null;
}

const ownedTodo = (userParam: string) =>
  `(user_id = ${userParam} OR (user_id IS NULL AND EXISTS (
    SELECT 1 FROM record WHERE record.id = todo.record_id AND record.user_id = ${userParam}
  )))`;

export async function update(
  id: string,
  fields: TodoUpdate,
  client?: Queryable,
): Promise<void> {
  await updateFields(id, fields, client);
}

/** Browser writes must match the authenticated owner, including record-owned legacy rows. */
export async function updateByUser(id: string, userId: string, fields: TodoUpdate): Promise<boolean> {
  return updateFields(id, fields, undefined, userId);
}

async function updateFields(
  id: string,
  fields: TodoUpdate,
  client?: Queryable,
  userId?: string,
): Promise<boolean> {
  const sets: string[] = [];
  const params: any[] = [];
  const placeholders = new Map<string, string>();
  let i = 1;

  // 通用字段遍历，减少重复代码
  const entries: Array<[string, any, ((v: any) => any)?]> = [
    ["text", fields.text],
    ["done", fields.done],
    ["estimated_minutes", fields.estimated_minutes],
    ["scheduled_start", fields.scheduled_start],
    ["scheduled_end", fields.scheduled_end],
    ["priority", fields.priority],
    ["impact", fields.impact],
    ["ai_actionable", fields.ai_actionable],
    ["ai_action_plan", fields.ai_action_plan, (v: any) => JSON.stringify(v)],
    ["goal_id", fields.goal_id],
    ["level", fields.level],
    ["status", fields.status],
    ["reminder_at", fields.reminder_at],
    ["reminder_before", fields.reminder_before],
    ["reminder_types", fields.reminder_types],
    ["reminder_sent", fields.reminder_sent],
    ["recurrence_rule", fields.recurrence_rule],
    ["recurrence_end", fields.recurrence_end],
    ["recurrence_parent_id", fields.recurrence_parent_id],
    ["wiki_page_id", fields.wiki_page_id],
  ];

  for (const [col, val, transform] of entries) {
    if (val !== undefined) {
      const placeholder = `$${i++}`;
      placeholders.set(col, placeholder);
      sets.push(`${col} = ${placeholder}`);
      params.push(transform ? transform(val) : val);
    }
  }

  if (sets.length === 0) {
    if (userId === undefined) return false;
    return !!await queryOne(`SELECT id FROM todo WHERE id = $1 AND ${ownedTodo("$2")}`, [id, userId], client);
  }
  if (userId !== undefined && (fields.scheduled_start !== undefined || fields.reminder_before !== undefined)) {
    if (fields.reminder_at === undefined) {
      const start = `${placeholders.get("scheduled_start") ?? "scheduled_start"}::timestamptz`;
      const minutes = `${placeholders.get("reminder_before") ?? "reminder_before"}::integer`;
      sets.push(`reminder_at = CASE WHEN ${minutes} > 0 THEN ${start} - ${minutes} * INTERVAL '1 minute' END`);
    }
    sets.push("reminder_sent = false");
  }
  sets.push("updated_at = now()");
  params.push(id);
  let ownership = "";
  if (userId !== undefined) {
    params.push(userId);
    ownership = ` AND ${ownedTodo(`$${params.length}`)}`;
  }
  return (await execute(`UPDATE todo SET ${sets.join(", ")} WHERE id = $${i}${ownership}`, params, client)) > 0;
}

/** 批量迁移 wiki_page_id 引用（merge 时用） */
export async function transferWikiPageRef(
  fromPageId: string,
  toPageId: string,
  client?: Queryable,
): Promise<number> {
  return execute(
    `UPDATE todo SET wiki_page_id = $1 WHERE wiki_page_id = $2 AND level >= 1`,
    [toPageId, fromPageId],
    client,
  );
}

export async function del(id: string): Promise<void> {
  await execute(`DELETE FROM todo WHERE id = $1`, [id]);
}

export async function deleteByUser(id: string, userId: string): Promise<boolean> {
  return (await execute(`DELETE FROM todo WHERE id = $1 AND ${ownedTodo("$2")}`, [id, userId])) > 0;
}

export async function toggle(id: string): Promise<Todo | null> {
  return queryOne<Todo>(
    `UPDATE todo SET done = NOT done WHERE id = $1 RETURNING *`,
    [id],
  );
}

export async function countByDateRange(
  deviceId: string,
  start: string,
  end: string,
): Promise<{ total: number; done: number }> {
  const row = await queryOne<{ total: string; done: string }>(
    `SELECT COUNT(*)::text AS total,
            COUNT(*) FILTER (WHERE t.done)::text AS done
     FROM todo t
     JOIN record r ON r.id = t.record_id
     WHERE r.device_id = $1 AND t.created_at >= $2 AND t.created_at <= $3`,
    [deviceId, start, end],
  );
  return {
    total: parseInt(row?.total ?? "0", 10),
    done: parseInt(row?.done ?? "0", 10),
  };
}

export async function countByUserDateRange(
  userId: string,
  start: string,
  end: string,
): Promise<{ total: number; done: number }> {
  const row = await queryOne<{ total: string; done: string }>(
    `SELECT COUNT(*)::text AS total,
            COUNT(*) FILTER (WHERE t.done)::text AS done
     FROM todo t
     JOIN record r ON r.id = t.record_id
     WHERE r.user_id = $1 AND t.created_at >= $2 AND t.created_at <= $3`,
    [userId, start, end],
  );
  return {
    total: parseInt(row?.total ?? "0", 10),
    done: parseInt(row?.done ?? "0", 10),
  };
}

/**
 * 计算连续记录天数（从昨天往前数，一次 SQL 查出近 30 天有 todo 的日期）
 */
export async function getStreak(
  opts: { userId?: string; deviceId?: string },
): Promise<number> {
  const { userId, deviceId } = opts;
  const [where, params] = userId
    ? ["user_id = $1", [userId]]
    : ["device_id = $1", [deviceId]];

  const rows = await query<{ d: string }>(
    `SELECT DISTINCT DATE(created_at) AS d FROM todo
     WHERE ${where} AND created_at >= NOW() - INTERVAL '30 days'
     ORDER BY d DESC`,
    params,
  );

  // 从昨天开始数连续天
  let streak = 0;
  for (let i = 1; i <= 30; i++) {
    const target = daysAgo(i);
    if (rows.some((r) => r.d.startsWith(target))) {
      streak++;
    } else {
      break;
    }
  }
  return streak;
}

export async function findPendingByDevice(deviceId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT t.* FROM todo t
     JOIN record r ON r.id = t.record_id
     WHERE r.device_id = $1 AND t.done = false
     ORDER BY t.created_at ASC`,
    [deviceId],
  );
}

export async function findRelayByDevice(deviceId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT t.* FROM todo t
     JOIN record r ON r.id = t.record_id
     WHERE r.device_id = $1 AND t.category = 'relay' AND t.done = false
     ORDER BY t.created_at ASC`,
    [deviceId],
  );
}

export async function findRelayByUser(userId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT t.* FROM todo t
     JOIN record r ON r.id = t.record_id
     WHERE r.user_id = $1 AND t.category = 'relay' AND t.done = false
     ORDER BY t.created_at ASC`,
    [userId],
  );
}

export async function findById(id: string): Promise<Todo | null> {
  return queryOne<Todo>(`SELECT * FROM todo WHERE id = $1`, [id]);
}

export async function findSubtasks(parentId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT * FROM todo WHERE parent_id = $1 ORDER BY created_at ASC`,
    [parentId],
  );
}

export async function createWithCategory(fields: {
  record_id: string;
  text: string;
  done?: boolean;
  category?: string;
  relay_meta?: Record<string, unknown>;
}): Promise<Todo> {
  const row = await queryOne<Todo>(
    `INSERT INTO todo (record_id, text, done, category, relay_meta)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [
      fields.record_id,
      fields.text,
      fields.done ?? false,
      fields.category ?? "action",
      fields.relay_meta ? JSON.stringify(fields.relay_meta) : null,
    ],
  );
  return row!;
}

// ── 统一模型方法（Goal 消解后）──────────────────────────────────────

/**
 * 创建目标/项目前查重（永久防护 Step 1c）
 *
 * 相似度 ≥ 0.75 → 返回已有记录（不创建）
 * 相似度 0.5-0.75 → 创建 suggested 状态
 * 相似度 < 0.5 → 正常创建
 */
export async function createWithDedup(params: {
  user_id: string;
  device_id: string;
  text: string;
  level: 1 | 2;
  source?: string;
  status?: string;
}): Promise<{ todo: Todo; action: "created" | "matched" | "suggested" }> {
  // 获取已有活跃目标
  const existing = await query<Todo>(
    `SELECT * FROM todo WHERE user_id = $1 AND level >= 1
     AND status IN ('active', 'progressing', 'suggested')`,
    [params.user_id],
  );

  if (existing.length > 0) {
    try {
      const newEmb = await getEmbedding(params.text);
      let bestMatch: { todo: Todo; similarity: number } | null = null;

      for (const ex of existing) {
        const exEmb = await getEmbedding(ex.text);
        const sim = cosineSimilarity(newEmb, exEmb);
        if (!bestMatch || sim > bestMatch.similarity) {
          bestMatch = { todo: ex, similarity: sim };
        }
      }

      if (bestMatch && bestMatch.similarity >= 0.75) {
        console.log(`[todo-dedup] Matched: "${params.text}" → "${bestMatch.todo.text}" (sim=${bestMatch.similarity.toFixed(3)})`);
        return { todo: bestMatch.todo, action: "matched" };
      }

      if (bestMatch && bestMatch.similarity >= 0.5) {
        console.log(`[todo-dedup] Suggested (possible dup): "${params.text}" ↔ "${bestMatch.todo.text}" (sim=${bestMatch.similarity.toFixed(3)})`);
        const todo = await createGoalAsTodo({
          ...params,
          status: "suggested",
        });
        return { todo, action: "suggested" };
      }
    } catch (e: any) {
      console.warn(`[todo-dedup] Embedding failed, creating without dedup: ${e.message}`);
    }
  }

  // 相似度 < 0.5 或无已有目标
  const todo = await createGoalAsTodo(params);
  console.log(`[todo-dedup] Created: "${params.text}"`);
  return { todo, action: "created" };
}

const TODO_DEDUP_THRESHOLD = 0.85;

/**
 * 普通待办（level=0）去重创建。
 * 相似度 ≥ 0.65 → 返回已有 todo（不创建）
 * 相似度 < 0.65 或无已有 todo → 正常创建
 * embedding 失败 → 降级直接创建
 */
export async function dedupCreate(fields: {
  record_id?: string | null;
  text: string;
  done?: boolean;
  impact?: number;
  goal_id?: string;
  scheduled_start?: string;
  estimated_minutes?: number;
  user_id?: string;
  device_id?: string;
  parent_id?: string;
  level?: number;
  status?: string;
  priority?: number;
  reminder_at?: string;
  reminder_before?: number;
  reminder_types?: string[];
  recurrence_rule?: string;
  recurrence_end?: string;
}): Promise<{ todo: Todo; action: "created" | "matched" }> {
  const userId = fields.user_id;
  if (!userId) {
    const todo = await create(fields);
    return { todo, action: "created" };
  }

  // 查询用户未完成的 level=0 待办
  const existing = await query<Todo>(
    `SELECT * FROM todo WHERE user_id = $1 AND done = false AND (level = 0 OR level IS NULL)`,
    [userId],
  );

  if (existing.length > 0) {
    try {
      const newEmb = await getEmbedding(fields.text);
      let bestMatch: { todo: Todo; similarity: number } | null = null;

      for (const ex of existing) {
        const exEmb = await getEmbedding(ex.text);
        const sim = cosineSimilarity(newEmb, exEmb);
        if (!bestMatch || sim > bestMatch.similarity) {
          bestMatch = { todo: ex, similarity: sim };
        }
      }

      if (bestMatch && bestMatch.similarity >= TODO_DEDUP_THRESHOLD) {
        console.log(`[todo-dedup-l0] Matched: "${fields.text}" → "${bestMatch.todo.text}" (sim=${bestMatch.similarity.toFixed(3)})`);
        return { todo: bestMatch.todo, action: "matched" };
      }
    } catch (e: any) {
      console.warn(`[todo-dedup-l0] Embedding failed, creating without dedup: ${e.message}`);
    }
  }

  const todo = await create(fields);
  console.log(`[todo-dedup-l0] Created: "${fields.text}"`);
  return { todo, action: "created" };
}

/** 创建 todo（level 0=行动, 1=目标, 2=项目） */
export async function createGoalAsTodo(fields: {
  user_id: string;
  device_id: string;
  text: string;
  level: 0 | 1 | 2;
  source?: string;
  status?: string;
  parent_id?: string;
}): Promise<Todo> {
  const row = await queryOne<Todo>(
    `INSERT INTO todo (user_id, device_id, text, level, status, parent_id, done)
     VALUES ($1, $2, $3, $4, $5, $6, false) RETURNING *`,
    [
      fields.user_id,
      fields.device_id,
      fields.text,
      fields.level,
      fields.status ?? "suggested",
      fields.parent_id ?? null,
    ],
  );
  return row!;
}

/** 更新 status，同步 done 字段保持一致 */
export async function updateStatus(id: string, status: string): Promise<void> {
  const done = status === "completed";
  await execute(
    `UPDATE todo SET status = $1, done = $2, updated_at = now() WHERE id = $3`,
    [status, done, id],
  );
}




/** 查询用户所有活跃目标（替代 goalRepo.findActiveByUser） */
export async function findActiveGoalsByUser(userId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT t.*,
            COALESCE(sc.cnt, 0)::int AS subtask_count,
            COALESCE(sc.done_cnt, 0)::int AS subtask_done_count
     FROM todo t
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS cnt, COUNT(*) FILTER (WHERE done)::int AS done_cnt
       FROM todo sub WHERE sub.parent_id = t.id
     ) sc ON true
     WHERE t.user_id = $1 AND t.level >= 1
       AND t.status IN ('active', 'progressing')
     ORDER BY t.created_at DESC`,
    [userId],
  );
}

/** 查询用户所有活跃目标（替代 goalRepo.findActiveByDevice） */
export async function findActiveGoalsByDevice(deviceId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT t.*,
            COALESCE(sc.cnt, 0)::int AS subtask_count,
            COALESCE(sc.done_cnt, 0)::int AS subtask_done_count
     FROM todo t
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS cnt, COUNT(*) FILTER (WHERE done)::int AS done_cnt
       FROM todo sub WHERE sub.parent_id = t.id
     ) sc ON true
     WHERE t.device_id = $1 AND t.level >= 1
       AND t.status IN ('active', 'progressing')
     ORDER BY t.created_at DESC`,
    [deviceId],
  );
}

/** 按 parent_id 查找子 todo（替代 goalRepo.findWithTodos） */
export async function findChildTodos(parentId: string): Promise<Todo[]> {
  return query<Todo>(
    `SELECT * FROM todo WHERE parent_id = $1 ORDER BY created_at`,
    [parentId],
  );
}

/** 侧边栏：按 wiki_page.title 分组统计（支持 user_id 或 device_id）
 * @deprecated 使用 getMyWorldData 替代
 * 注意：返回字段名仍为 domain（前端兼容），数据来源已改为 wiki_page.title
 */
export async function getDimensionSummary(userId: string | null, deviceId?: string): Promise<Array<{
  domain: string;
  pending_count: number;
  goal_count: number;
}>> {
  const whereClause = userId ? "t.user_id = $1" : "t.device_id = $1";
  const param = userId ?? deviceId;
  if (!param) return [];
  return query(
    `SELECT COALESCE(wp.title, '其他') AS domain,
            COUNT(*) FILTER (WHERE t.level = 0 AND t.done = false)::int AS pending_count,
            COUNT(*) FILTER (WHERE t.level >= 1 AND t.status IN ('active', 'progressing'))::int AS goal_count
     FROM todo t
     LEFT JOIN wiki_page wp ON wp.id = t.wiki_page_id
     WHERE (${whereClause}) AND t.status != 'archived'
     GROUP BY COALESCE(wp.title, '其他')
     ORDER BY pending_count DESC`,
    [param],
  );
}

// ── My World 侧边栏树结构 ──────────────────────────────────────

export interface MyWorldNode {
  id: string;
  type: "l2_cluster" | "l1_cluster" | "goal" | "action";
  title: string;
  memberCount?: number;
  subtaskTotal?: number;
  subtaskDone?: number;
  status?: string;
  done?: boolean;
  children: MyWorldNode[];
}

/** 从 nucleus 字符串提取聚类名称：格式 "[名称] 描述" → "名称" */
function extractClusterName(nucleus: string): string {
  const m = nucleus.match(/^\[(.+?)\]/);
  return m ? m[1] : nucleus.slice(0, 20);
}

/** 侧边栏"我的世界"：组装树结构（wiki_page → 目标 → 行动） */
export async function getMyWorldData(userId: string): Promise<MyWorldNode[]> {
  // 1. 查所有有目标关联的活跃 wiki_page
  const wikiPages = await query<{
    id: string;
    title: string;
    record_count: number;
  }>(
    `SELECT wp.id, wp.title,
            COUNT(wpr.record_id)::int AS record_count
     FROM wiki_page wp
     LEFT JOIN wiki_page_record wpr ON wpr.wiki_page_id = wp.id
     WHERE wp.user_id = $1 AND wp.status = 'active'
     GROUP BY wp.id, wp.title
     ORDER BY COUNT(wpr.record_id) DESC`,
    [userId],
  );

  // 2. 查所有 level>=1 目标
  const goals = await query<Todo & { subtask_count: number; subtask_done_count: number }>(
    `SELECT t.*,
            COALESCE(sc.cnt, 0)::int AS subtask_count,
            COALESCE(sc.done_cnt, 0)::int AS subtask_done_count
     FROM todo t
     LEFT JOIN LATERAL (
       SELECT COUNT(*)::int AS cnt, COUNT(*) FILTER (WHERE done)::int AS done_cnt
       FROM todo sub WHERE sub.parent_id = t.id
     ) sc ON true
     WHERE t.user_id = $1 AND t.level >= 1
       AND t.status IN ('active', 'progressing')
     ORDER BY t.updated_at DESC NULLS LAST`,
    [userId],
  );

  // 按 wiki_page_id 分组
  const goalsByPage = new Map<string, typeof goals>();
  const orphanGoals: typeof goals = [];
  for (const g of goals) {
    const pid = g.wiki_page_id;
    if (pid) {
      const list = goalsByPage.get(pid) ?? [];
      list.push(g);
      goalsByPage.set(pid, list);
    } else if (!g.parent_id) {
      orphanGoals.push(g);
    }
  }

  // 3. 查第三级子任务（goals 的子项）
  const goalIds = goals.map(g => g.id);
  const actions = goalIds.length > 0
    ? await query<Todo>(
        `SELECT * FROM todo
         WHERE parent_id = ANY($1) AND level = 0 AND status != 'archived'
         ORDER BY created_at`,
        [goalIds],
      )
    : [];

  const actionsByParent = new Map<string, Todo[]>();
  for (const a of actions) {
    const list = actionsByParent.get(a.parent_id!) ?? [];
    list.push(a);
    actionsByParent.set(a.parent_id!, list);
  }

  // ── 辅助函数：构建目标节点 ──
  function buildGoalNode(g: typeof goals[0]): MyWorldNode {
    const childActions = actionsByParent.get(g.id) ?? [];
    return {
      id: g.id,
      type: "goal",
      title: g.text,
      status: g.status ?? "active",
      subtaskTotal: g.subtask_count,
      subtaskDone: g.subtask_done_count,
      children: childActions.slice(0, 10).map(a => ({
        id: a.id,
        type: "action" as const,
        title: a.text,
        done: a.done,
        children: [],
      })),
    };
  }

  // ── 组装节点 ──
  const nodes: MyWorldNode[] = [];
  const allPageIds = wikiPages.map(p => p.id);

  // wiki_page 主题节点（有目标关联的）
  for (const page of wikiPages) {
    const pageGoals = goalsByPage.get(page.id) ?? [];
    if (pageGoals.length === 0) continue;
    nodes.push({
      id: page.id,
      type: "l1_cluster",
      title: page.title,
      memberCount: page.record_count,
      children: pageGoals.slice(0, 8).map(buildGoalNode),
    });
  }

  // 独立目标（无 wiki_page 归属、无父级）
  for (const g of orphanGoals.slice(0, 15)) {
    nodes.push(buildGoalNode(g));
  }

  return nodes;
}

// ── 周期任务方法 ──────────────────────────────────────────────────

/** 查询所有活跃的周期模板（非实例、有 recurrence_rule） */
export async function findRecurrenceTemplates(opts: {
  userId?: string;
  deviceId?: string;
}): Promise<Todo[]> {
  const { userId, deviceId } = opts;
  const [where, params] = userId
    ? ["user_id = $1", [userId]]
    : ["device_id = $1", [deviceId]];

  return query<Todo>(
    `SELECT * FROM todo
     WHERE ${where}
       AND recurrence_rule IS NOT NULL
       AND recurrence_parent_id IS NULL
       AND (recurrence_end IS NULL OR recurrence_end >= CURRENT_DATE)
     ORDER BY created_at`,
    params,
  );
}

/** 检查某日某模板是否已有实例 */
export async function hasInstanceForDate(
  templateId: string,
  date: string,
): Promise<boolean> {
  const row = await queryOne<{ exists: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM todo
       WHERE recurrence_parent_id = $1
         AND scheduled_start::date = $2::date
     ) AS exists`,
    [templateId, date],
  );
  return row?.exists ?? false;
}

/** 从模板创建周期实例 */
export async function createRecurrenceInstance(
  template: Todo,
  date: string,
): Promise<Todo> {
  // 拼接日期 + 模板的时间部分（scheduled_start 可能是 string 或 Date）
  const startStr = template.scheduled_start
    ? (typeof template.scheduled_start === "string" ? template.scheduled_start : new Date(template.scheduled_start as any).toISOString())
    : null;
  const timePart = startStr
    ? startStr.split("T")[1] ?? "09:00:00"
    : "09:00:00";
  const scheduledStart = `${date}T${timePart}`;

  // 计算 reminder_at
  let reminderAt: string | undefined;
  if (template.reminder_before && template.reminder_before > 0) {
    const ms = new Date(scheduledStart).getTime() - template.reminder_before * 60000;
    reminderAt = new Date(ms).toISOString();
  }

  return create({
    text: template.text,
    user_id: template.user_id ?? undefined,
    device_id: template.device_id ?? undefined,
    record_id: template.record_id,
    scheduled_start: scheduledStart,
    priority: template.priority,
    estimated_minutes: template.estimated_minutes ?? undefined,
    reminder_at: reminderAt,
    reminder_before: template.reminder_before ?? undefined,
    reminder_types: template.reminder_types ?? undefined,
    recurrence_parent_id: template.id,
    parent_id: template.parent_id ?? undefined,
  });
}

/** 查询今日未完成的周期实例（用于模板修改同步） */
export async function findTodayInstanceOfTemplate(
  templateId: string,
): Promise<Todo | null> {
  return queryOne<Todo>(
    `SELECT * FROM todo
     WHERE recurrence_parent_id = $1
       AND scheduled_start::date = CURRENT_DATE
       AND done = false
     LIMIT 1`,
    [templateId],
  );
}

// ── 提醒方法 ──────────────────────────────────────────────────────

/** 查询即将到来的提醒（窗口内、未完成、未发送） */
export async function findPendingReminders(
  windowStart: string,
  windowEnd: string,
): Promise<Todo[]> {
  return query<Todo>(
    `SELECT * FROM todo
     WHERE reminder_at >= $1 AND reminder_at < $2
       AND done = false
       AND reminder_sent = false
     ORDER BY reminder_at`,
    [windowStart, windowEnd],
  );
}

/** 标记提醒已发送 */
export async function markReminderSent(todoId: string): Promise<void> {
  await execute(
    `UPDATE todo SET reminder_sent = true WHERE id = $1`,
    [todoId],
  );
}

/** 根据 scheduled_start 和 reminder_before 重算 reminder_at */
export async function recalcReminderAt(todoId: string): Promise<void> {
  await execute(
    `UPDATE todo SET
       reminder_at = CASE
         WHEN scheduled_start IS NOT NULL AND reminder_before IS NOT NULL AND reminder_before > 0
         THEN scheduled_start - (reminder_before || ' minutes')::interval
         ELSE NULL
       END,
       reminder_sent = false
     WHERE id = $1`,
    [todoId],
  );
}
