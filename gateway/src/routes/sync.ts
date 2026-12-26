import type { Router } from "../router.js";
import { readBody, sendJson, sendError, getUserId } from "../lib/http-helpers.js";
import { recordRepo } from "../db/repositories/index.js";
import { query } from "../db/pool.js";

const CURSOR_TIMESTAMP = /^(?!0000)\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/;
const CURSOR_RECORD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isValidCursorTimestamp(value: string): boolean {
  if (!CURSOR_TIMESTAMP.test(value)) return false;
  const day = value.slice(0, 10);
  const stamp = `${day}T00:00:00.000Z`;
  const midnight = new Date(stamp);
  return !Number.isNaN(midnight.getTime()) && midnight.toISOString() === stamp;
}

export function registerSyncRoutes(router: Router) {
  // Push sync entries
  router.post("/api/v1/sync/push", async (req, res) => {
    const userId = getUserId(req);
    const { entries } = await readBody<{ entries: any[] }>(req);
    let uploaded = 0;
    for (const entry of entries ?? []) {
      await recordRepo.create({
        user_id: userId ?? undefined,
        status: entry.status ?? "completed",
        source: entry.source ?? "voice",
      });
      uploaded++;
    }
    sendJson(res, { uploaded });
  });

  // Pull sync (cursor-based) — uses userId for cross-device data
  router.get("/api/v1/sync/pull", async (req, res, _params, qp) => {
    const userId = getUserId(req);
    const cursor = qp.cursor;
    const limit = 50;
    const [timestamp, recordId, extra] = cursor?.split("|", 3) ?? [];
    if (cursor !== undefined && (
      !timestamp || !isValidCursorTimestamp(timestamp) ||
      (recordId !== undefined && !CURSOR_RECORD_ID.test(recordId)) || extra !== undefined
    )) {
      sendError(res, "Invalid sync cursor", 400);
      return;
    }

    // A legacy timestamp has no record ID, so records must have a later created_at.
    const rows = await query<Record<string, unknown> & { sync_cursor: string }>(
      `SELECT record.*,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || id::text AS sync_cursor
       FROM record
       WHERE user_id = $1
         AND ($2::timestamptz IS NULL OR (created_at, id) > ($2::timestamptz, $3::uuid))
       ORDER BY created_at ASC, id ASC
       LIMIT $4`,
      [userId, timestamp ?? null, recordId ?? null, limit],
    );

    const records = rows.map(({ sync_cursor: _cursor, ...record }) => record);
    const newCursor = rows.at(-1)?.sync_cursor ?? cursor ?? null;
    sendJson(res, { records, cursor: newCursor });
  });
}
