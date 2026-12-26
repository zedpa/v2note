import type { Router } from "../router.js";
import { readBody, sendJson, sendError, getUserId } from "../lib/http-helpers.js";
import { getPool, query as dbQuery } from "../db/pool.js";
import {
  recordRepo,
  transcriptRepo,
  summaryRepo,
  tagRepo,
  todoRepo,
  ideaRepo,
} from "../db/repositories/index.js";
import { processEntry } from "../handlers/process.js";
import { getSignedUrl, isOssConfigured } from "../storage/oss.js";
import { isValidClientId, isClientIdUniqueViolation } from "../lib/client-id.js";
import { MAX_ASR_UPLOAD_BYTES } from "../lib/qwen-asr.js";
import { getProactiveEngine } from "../proactive/engine.js";

/**
 * A1（fix-cold-resume-silent-loss Phase 3）：
 * POST /records 并发时可能两条同 (userId, client_id) 请求都 miss 了 findByClientId，
 * 导致第二条 INSERT 撞 partial unique index 抛 Postgres 23505。
 * 原先会冒泡成 500，触发前端重试风暴。
 *
 * 捕获到约束冲突后回退一次 findByClientId 返回已存在行，语义等同于"幂等成功"。
 * 判定函数已收敛到 ../lib/client-id.js（WS 侧 asr handler 复用同一判定）。
 */

export function registerRecordRoutes(router: Router) {
  // Get signed audio URL for a record
  router.get("/api/v1/records/:id/audio", async (_req, res, params) => {
    const record = await recordRepo.findById(params.id);
    if (!record || !record.audio_path) {
      sendJson(res, { error: "Audio not found" }, 404);
      return;
    }
    try {
      const { getSignedUrl, isOssConfigured } = await import("../storage/oss.js");
      if (!isOssConfigured()) {
        sendJson(res, { error: "OSS not configured" }, 500);
        return;
      }
      const url = await getSignedUrl(record.audio_path);
      sendJson(res, { url });
    } catch (err: any) {
      sendJson(res, { error: err.message }, 500);
    }
  });

  // List records (with summary + tags)
  router.get("/api/v1/records", async (req, res, _params, query) => {
    const userId = getUserId(req);
    if (!userId) { sendError(res, "Unauthorized", 401); return; }
    const limit = parseInt(query.limit ?? "100", 10);
    const offset = parseInt(query.offset ?? "0", 10);
    const notebook = query.notebook;
    const wikiPageId = query.wiki_page_id;

    let records;

    if (wikiPageId === "__inbox__" && userId) {
      // 收件箱：未关联任何 wiki page 的 records
      const { query: dbQuery } = await import("../db/pool.js");
      records = await dbQuery<any>(
        `SELECT r.* FROM record r
         WHERE r.user_id = $1 AND r.status = 'completed' AND r.archived = false
           AND NOT EXISTS (SELECT 1 FROM wiki_page_record wpr WHERE wpr.record_id = r.id)
         ORDER BY r.created_at DESC LIMIT $2 OFFSET $3`,
        [userId, limit, offset],
      );
    } else if (wikiPageId && userId) {
      // 按 wiki page 过滤：通过 wiki_page_record 关联
      const { query: dbQuery } = await import("../db/pool.js");
      records = await dbQuery<any>(
        `SELECT r.* FROM record r
         JOIN wiki_page_record wpr ON wpr.record_id = r.id
         WHERE r.user_id = $1 AND wpr.wiki_page_id = $2
           AND r.status = 'completed' AND r.archived = false
         ORDER BY r.created_at DESC LIMIT $3 OFFSET $4`,
        [userId, wikiPageId, limit, offset],
      );
    } else {
      records = await recordRepo.findByUser(userId, {
        archived: false,
        limit,
        offset,
        notebook: notebook !== undefined ? notebook : undefined,
      });
    }

    // 批量加载关联数据（3 次查询，替代 N+1）
    const ids = records.map((r) => r.id);
    const [summaries, transcripts, tagRows] = await Promise.all([
      ids.length > 0 ? summaryRepo.findByRecordIds(ids) : [],
      ids.length > 0 ? transcriptRepo.findByRecordIds(ids) : [],
      ids.length > 0 ? tagRepo.findByRecordIds(ids) : [],
    ]);

    // 按 record_id 分组 tags
    const tagMap: Record<string, Array<{ id: string; name: string }>> = {};
    for (const row of tagRows) {
      if (!tagMap[row.record_id]) tagMap[row.record_id] = [];
      tagMap[row.record_id].push({ id: row.id, name: row.name });
    }
    const summaryMap = Object.fromEntries(
      summaries.map((s) => [s.record_id, s]),
    );
    const transcriptMap = Object.fromEntries(
      transcripts.map((t) => [t.record_id, t]),
    );

    // 为 OSS 图片 URL 生成签名（私有 bucket 需要签名才能访问）
    const needSign = isOssConfigured();
    const items = await Promise.all(
      records.map(async (r) => {
        let fileUrl = r.file_url;
        if (needSign && fileUrl && fileUrl.startsWith("http") && !fileUrl.startsWith("data:")) {
          try {
            fileUrl = await getSignedUrl(fileUrl);
          } catch { /* 签名失败保留原 URL */ }
        }
        return {
          ...r,
          file_url: fileUrl,
          summary: summaryMap[r.id] ?? null,
          transcript: transcriptMap[r.id] ?? null,
          tags: tagMap[r.id] ?? [],
        };
      }),
    );

    sendJson(res, items);
  });

  // Search records (must be before :id to avoid "search" being captured as an id)
  router.get("/api/v1/records/search", async (req, res, _params, query) => {
    const userId = getUserId(req);
    if (!userId) { sendError(res, "Unauthorized", 401); return; }
    const q = query.q ?? "";
    if (!q) {
      sendJson(res, []);
      return;
    }
    const records = await recordRepo.searchByUser(userId, q);

    // Batch load summaries and tags (same as list route)
    const ids = records.map((r) => r.id);
    const [summaries, tagsByRecord] = await Promise.all([
      ids.length > 0
        ? Promise.all(ids.map((id) => summaryRepo.findByRecordId(id)))
        : [],
      ids.length > 0
        ? Promise.all(
            ids.map((id) =>
              tagRepo.findByRecordId(id).then((tags) => ({ id, tags })),
            ),
          )
        : [],
    ]);

    const summaryMap = Object.fromEntries(
      summaries.filter(Boolean).map((s) => [s!.record_id, s]),
    );
    const tagMap = Object.fromEntries(
      tagsByRecord.map((t) => [t.id, t.tags]),
    );

    const items = records.map((r) => ({
      ...r,
      summary: summaryMap[r.id] ?? null,
      tags: tagMap[r.id] ?? [],
    }));

    sendJson(res, items);
  });

  // Get single record (with all associations)
  router.get("/api/v1/records/:id", async (req, res, params) => {
    const userId = getUserId(req);
    if (!userId) { sendError(res, "Unauthorized", 401); return; }
    const record = await recordRepo.findById(params.id);
    if (!record || record.user_id !== userId) {
      sendJson(res, { error: "Record not found" }, 404);
      return;
    }

    const [transcript, summary, tags, todos, ideas] = await Promise.all([
      transcriptRepo.findByRecordId(params.id),
      summaryRepo.findByRecordId(params.id),
      tagRepo.findByRecordId(params.id),
      todoRepo.findByRecordId(params.id),
      ideaRepo.findByRecordId(params.id),
    ]);

    let fileUrl = record.file_url;
    if (isOssConfigured() && fileUrl && fileUrl.startsWith("http") && !fileUrl.startsWith("data:")) {
      try { fileUrl = await getSignedUrl(fileUrl); } catch { /* keep original */ }
    }

    sendJson(res, { ...record, file_url: fileUrl, transcript, summary, tags, todos, ideas });
  });

  // Create record
  // 支持 client_id 幂等（见 fix-cold-resume-silent-loss §6）：
  //   - 同一 (userId, client_id) 的重复 POST → 直接返回已有行，不创建
  //   - 未携带 client_id 时退化为普通创建（向后兼容）
  //   - A2: client_id 格式非法 → 视为未传（warn 日志后走普通创建），不阻塞请求
  //   - A1: create 触发 23505 → 回退 find 返回已有行（幂等成功，200 OK）
  router.post("/api/v1/records", async (req, res) => {
    const userId = getUserId(req);
    if (!userId) { sendError(res, "Unauthorized", 401); return; }
    const body = await readBody<{
      status?: string;
      source?: string;
      location_text?: string;
      duration_seconds?: number;
      notebook?: string;
      client_id?: string;
    }>(req);

    // A2: client_id 格式校验。非法值 → 剔除后走普通创建，不阻塞。
    let clientId: string | null = null;
    if (body.client_id !== undefined && body.client_id !== null) {
      if (isValidClientId(body.client_id)) {
        clientId = body.client_id;
      } else {
        const raw: unknown = body.client_id;
        const preview: string =
          typeof raw === "string" ? (raw as string).slice(0, 40) : typeof raw;
        console.warn(`[records] invalid client_id rejected (user=${userId}): ${preview}`);
      }
    }

    // 幂等短路：命中已有行直接回放
    if (clientId) {
      const existing = await recordRepo.findByClientId(userId, clientId);
      if (existing) {
        sendJson(res, { ...existing, id: existing.id, client_id: existing.client_id });
        return;
      }
    }

    const { client_id: _omit, ...rest } = body;
    try {
      const record = await recordRepo.create({
        device_id: undefined,
        user_id: userId,
        ...rest,
        client_id: clientId,
      });
      sendJson(res, { id: record.id, client_id: record.client_id ?? clientId ?? null }, 201);
    } catch (err) {
      // A1: 并发插入撞 partial unique index → 回退 find，返回已有行
      if (clientId && isClientIdUniqueViolation(err)) {
        const existing = await recordRepo.findByClientId(userId, clientId);
        if (existing) {
          console.warn(
            `[records] 23505 race resolved by idempotent replay (user=${userId}, client_id=${clientId})`,
          );
          sendJson(res, { ...existing, id: existing.id, client_id: existing.client_id });
          return;
        }
      }
      throw err;
    }
  });

  // Retry audio: receive WAV, transcribe, process
  router.post("/api/v1/records/:id/retry-audio", async (req, res, params) => {
    const userId = getUserId(req);
    if (!userId) { sendError(res, "Unauthorized", 401); return; }
    if (process.env.GATEWAY_LOCAL_ONLY === "1") {
      sendError(res, "本地网关未启用云端语音识别", 503);
      return;
    }

    const record = await recordRepo.findById(params.id);
    if (!record || record.user_id !== userId) {
      sendJson(res, { error: "Record not found" }, 404);
      return;
    }

    let claim: string | undefined;
    try {
      if (record.status !== "pending_retry") {
        const existing = await transcriptRepo.findByRecordId(record.id);
        if (existing?.text.trim()) {
          sendJson(res, { recordId: record.id, transcript: existing.text });
        } else {
          sendError(res, "这条录音暂未完成识别，请稍后重试", 503);
        }
        return;
      }

      // 读取 request body 为 Buffer（WAV 二进制数据）
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req) {
        const data = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        bytes += data.length;
        if (bytes > MAX_ASR_UPLOAD_BYTES) {
          sendError(res, "录音超过可识别的长度", 413);
          return;
        }
        chunks.push(data);
      }
      const wavBuffer = Buffer.concat(chunks, bytes);

      if (wavBuffer.length < 100) {
        sendJson(res, { error: "Audio data too small" }, 400);
        return;
      }

      const [claimed] = await dbQuery<{ claim: string }>(
        `UPDATE record SET status = 'processing', updated_at = clock_timestamp()
          WHERE id = $1 AND user_id = $2 AND status = 'pending_retry'
          RETURNING updated_at::text AS claim`,
        [record.id, userId],
      );
      if (!claimed) {
        sendError(res, "录音状态已变更，请稍后重试", 503);
        return;
      }
      claim = claimed.claim;

      const { transcribeAudioFile } = await import("../handlers/asr.js");
      const transcript = await transcribeAudioFile(wavBuffer, undefined, { userId });
      if (!transcript.trim()) throw new Error("ASR returned no final transcript");

      const client = await getPool().connect();
      let discardClient = false;
      try {
        await client.query("BEGIN");
        const saved = await client.query(
          `UPDATE record SET updated_at = clock_timestamp()
            WHERE id = $1 AND user_id = $2 AND status = 'processing' AND updated_at = $3::timestamptz`,
          [record.id, userId, claim],
        );
        if (saved.rowCount !== 1) throw new Error("ASR retry claim no longer active");
        await transcriptRepo.create({ record_id: record.id, text: transcript, language: "zh" }, client);
        await client.query("COMMIT");
        claim = undefined;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => { discardClient = true; });
        throw err;
      } finally {
        client.release(discardClient);
      }

      // 上传 OSS
      try {
        const { uploadPCM, isOssConfigured } = await import("../storage/oss.js");
        if (isOssConfigured()) {
          // WAV 去掉 44 字节 header 得到 PCM
          const pcmData = wavBuffer.subarray(44);
          const audioUrl = await uploadPCM(userId, [pcmData]);
          await recordRepo.updateFields(record.id, { audio_path: audioUrl });
        }
      } catch (err) {
        console.error("[retry-audio] OSS upload failed:", err);
      }

      // 触发 AI 处理（后台）
      processEntry({
        text: transcript,
        deviceId: userId,
        userId,
        recordId: record.id,
        notebook: record.notebook ?? undefined,
        forceCommand: false,
        sourceContext: "timeline",
      })
        .then((result) => {
          // fix-recording-display-latency 方案 2：HTTP 路径处理完成后即时推送
          // process.result（格式同 WS 实时路径）；用户离线时 sendToUser 返回 false 静默丢弃
          try {
            getProactiveEngine().sendToUser(userId, {
              type: "process.result",
              payload: result,
            });
          } catch (pushErr) {
            console.warn("[retry-audio] process.result push failed:", pushErr);
          }
        })
        .catch((err) => {
          console.error("[retry-audio] Process error:", err);
        });

      sendJson(res, { recordId: record.id, transcript });
    } catch {
      if (claim) {
        // If the gateway exits mid-request, the stale-record sweeper releases the claim.
        await dbQuery(
          `UPDATE record SET status = 'pending_retry', updated_at = clock_timestamp()
            WHERE id = $1 AND user_id = $2 AND status = 'processing' AND updated_at = $3::timestamptz`,
          [record.id, userId, claim],
        ).catch(() => console.warn(`[retry-audio] Claim recovery deferred for record ${record.id}`));
      }
      console.error(`[retry-audio] Failed for record ${record.id}`);
      sendError(res, "语音识别失败，请重试", 500);
    }
  });

  // Create manual note (content + optional AI processing)
  // 支持 client_id 幂等（同 POST /records）：
  //   - 命中已有 (userId, client_id) 时，确认原文和摘要完整再回放
  //   - A2: 非法 client_id 忽略（走普通创建）
  //   - A1: create 并发撞 23505 → 回退 find 返回已有行，跳过 transcript/summary 重复写入
  router.post("/api/v1/records/manual", async (req, res) => {
    const userId = getUserId(req);
    if (!userId) { sendError(res, "Unauthorized", 401); return; }
    const { content, tags, useAi, notebook, client_id, created_at, source_type } = await readBody<{
      content: string;
      tags?: string[];
      useAi?: boolean;
      notebook?: string;
      client_id?: string;
      created_at?: string;
      source_type?: "think" | "material";
    }>(req);

    if (source_type !== undefined && source_type !== "think" && source_type !== "material") {
      sendError(res, "source_type must be 'think' or 'material'", 400);
      return;
    }

    let capturedAt: string | undefined;
    if (created_at !== undefined) {
      const timestamp = typeof created_at === "string" ? Date.parse(created_at) : NaN;
      if (!Number.isFinite(timestamp) || created_at !== new Date(timestamp).toISOString()) {
        sendError(res, "created_at must be an ISO UTC timestamp with milliseconds", 400);
        return;
      }
      capturedAt = created_at;
    }

    // A2: client_id 格式校验
    const shouldUseAi = useAi && process.env.GATEWAY_LOCAL_ONLY !== "1";
    let clientId: string | null = null;
    if (client_id !== undefined && client_id !== null) {
      if (isValidClientId(client_id)) {
        clientId = client_id;
      } else {
        const raw: unknown = client_id;
        const preview: string =
          typeof raw === "string" ? (raw as string).slice(0, 40) : typeof raw;
        console.warn(
          `[records/manual] invalid client_id rejected (user=${userId}): ${preview}`,
        );
      }
    }

    const replay = async (id: string) => {
      const existing = await recordRepo.findByClientId(userId, id);
      if (!existing) return false;
      const [transcript, summary] = await Promise.all([
        transcriptRepo.findByRecordId(existing.id),
        summaryRepo.findByRecordId(existing.id),
      ]);
      if (!transcript || !summary) {
        sendError(res, "已有记录保存不完整，无法确认同步成功。", 409);
      } else {
        sendJson(res, { ...existing, id: existing.id, client_id: existing.client_id });
      }
      return true;
    };
    if (clientId && await replay(clientId)) return;

    let record;
    try {
      const client = await getPool().connect();
      let discardClient = false;
      try {
        await client.query("BEGIN");
        record = await recordRepo.create({
          user_id: userId,
          status: shouldUseAi ? "processing" : "completed",
          source: "manual",
          source_type,
          notebook: notebook || undefined,
          client_id: clientId,
        }, client);
        await transcriptRepo.create({ record_id: record.id, text: content, language: "zh" }, client);
        await summaryRepo.create({
          record_id: record.id,
          title: content.slice(0, 50),
          short_summary: content,
        }, client);

        // 服务端 created_at 用于增量同步游标，本机录入时间单独存放。
        if (capturedAt) await recordRepo.mergeMetadata(record.id, { captured_at: capturedAt }, client);

        for (const tagName of tags?.slice(0, 5) ?? []) {
          const tag = await tagRepo.upsert(tagName, client);
          await tagRepo.addToRecord(record.id, tag.id, client);
        }

        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => { discardClient = true; });
        throw err;
      } finally {
        client.release(discardClient);
      }
    } catch (err) {
      // 并发请求可能先提交同一条记录。回滚并释放连接后才查询。
      if (clientId && isClientIdUniqueViolation(err) && await replay(clientId)) return;
      throw err;
    }

    // Optional AI processing in background
    if (shouldUseAi) {
      processEntry({
        text: content,
        deviceId: userId,
        userId,
        recordId: record.id,
        notebook: notebook || undefined,
      }).catch((err) => console.error("[records/manual] AI processing failed:", err));
    }

    sendJson(res, {
      id: record.id,
      client_id: record.client_id ?? clientId ?? null,
    }, 201);
  });

  // Update record
  router.patch("/api/v1/records/:id", async (req, res, params) => {
    const body = await readBody<{
      status?: string;
      archived?: boolean;
      duration_seconds?: number;
      short_summary?: string;
    }>(req);

    const { short_summary, ...recordFields } = body;
    if (Object.keys(recordFields).length > 0) {
      await recordRepo.updateFields(params.id, recordFields);
    }
    if (short_summary !== undefined) {
      await summaryRepo.update(params.id, { short_summary });
    }
    sendJson(res, { ok: true });
  });

  // Toggle source_type
  router.patch("/api/v1/records/:id/source-type", async (req, res, params) => {
    const { source_type } = await readBody<{ source_type: "think" | "material" }>(req);
    if (!source_type || !["think", "material"].includes(source_type)) {
      sendJson(res, { error: "source_type must be 'think' or 'material'" }, 400);
      return;
    }
    await recordRepo.updateFields(params.id, { source_type });
    sendJson(res, { ok: true });
  });

  // Delete records
  router.delete("/api/v1/records", async (req, res) => {
    const { ids } = await readBody<{ ids: string[] }>(req);
    // Phase 9: 删除前查找关联的 wiki page，删除后标记 needs_recompile
    if (ids?.length) {
      try {
        const linkedPages = await dbQuery<{ wiki_page_id: string }>(
          `SELECT DISTINCT wiki_page_id FROM wiki_page_record WHERE record_id = ANY($1)`,
          [ids],
        );
        // 先删除 record（CASCADE 清理 wiki_page_record）
        const count = await recordRepo.deleteByIds(ids);
        // 标记相关 page 需要重编译
        if (linkedPages.length > 0) {
          const pageIds = linkedPages.map((p) => p.wiki_page_id);
          dbQuery(
            `UPDATE wiki_page SET updated_at = now() WHERE id = ANY($1)`,
            [pageIds],
          ).catch(() => {});
        }
        sendJson(res, { deleted: count });
      } catch (err: any) {
        sendError(res, err.message, 500);
      }
    } else {
      sendJson(res, { deleted: 0 });
    }
  });

}
