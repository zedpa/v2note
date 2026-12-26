import cluster from "node:cluster";
import { availableParallelism } from "node:os";
import { createServer, type IncomingMessage } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { config } from "dotenv";
import { processEntry, refineTodoCommands, type ProcessPayload, type ProcessResult } from "./handlers/process.js";
import { todoRepo } from "./db/repositories/index.js";
import { getPool } from "./db/pool.js";
import { initChat, sendChatMessage, endChat, rebuildSystemPrompt, type ChatStartPayload } from "./handlers/chat.js";
import { chatMessageRepo } from "./db/repositories/index.js";
import { maybeCompress } from "./handlers/chat-compression.js";
import { shouldTriggerMemory } from "./handlers/chat-memory-trigger.js";
import { findCachedChatReply } from "./handlers/chat-idempotency.js";
import { isValidClientId } from "./lib/client-id.js";
import { aggregateTodos } from "./handlers/todo.js";
import { startASR, sendAudioChunk, stopASR, cancelASR, type ASRMode } from "./handlers/asr.js";
import { getSession } from "./session/manager.js";
import { today as tzToday, now as tzNow, toLocalDateTime } from "./lib/tz.js";
import { Router } from "./router.js";
import { sendJson, sendError } from "./lib/http-helpers.js";
import { iterateStreamWithTimeout, StreamTimeoutError } from "./lib/stream-utils.js";
import { handleCors } from "./middleware/cors.js";
import { registerDeviceRoutes } from "./routes/devices.js";
import { registerRecordRoutes } from "./routes/records.js";
import { registerTranscriptRoutes } from "./routes/transcripts.js";
import { registerTagRoutes } from "./routes/tags.js";
import { registerTodoRoutes } from "./routes/todos.js";
import { registerIdeaRoutes } from "./routes/ideas.js";
import { registerReviewRoutes } from "./routes/reviews.js";
import { registerStatsRoutes } from "./routes/stats.js";
import { registerSkillRoutes } from "./routes/skills.js";
import { registerExportRoutes } from "./routes/export.js";
import { registerSyncRoutes } from "./routes/sync.js";
import { registerMemoryRoutes } from "./routes/memory.js";
import { registerSoulRoutes } from "./routes/soul.js";
import { registerDailyLoopRoutes } from "./routes/daily-loop.js";
import { registerGoalRoutes } from "./routes/goals.js";
import { registerProfileRoutes } from "./routes/profile.js";
import { registerNotebookRoutes } from "./routes/notebooks.js";
import { registerMCPServerRoutes } from "./mcp/server.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerReleaseRoutes } from "./routes/releases.js";
import { registerCognitiveStatsRoutes } from "./routes/cognitive-stats.js";
import { registerIngestRoutes } from "./routes/ingest.js";
import { registerOnboardingRoutes } from "./routes/onboarding.js";
import { registerTopicRoutes } from "./routes/topics.js";
import { registerVocabularyRoutes } from "./routes/vocabulary.js";
import { registerNotificationRoutes } from "./routes/notifications.js";
import { registerChatRoutes } from "./routes/chat.js";
import { registerWikiRoutes } from "./routes/wiki.js";
import { registerFeedbackRoutes } from "./routes/feedback.js";
import { registerEventRoutes } from "./routes/events.js";
import { registerTestHelperRoutes } from "./routes/test-helpers.js";
import { registerIMRoutes } from "./routes/im.js";
import { registerOpsRoutes } from "./routes/ops.js";
import { startStaleRecordSweeper } from "./jobs/sweep-stale-records.js";
import { startFeedbackAutoCloseJob } from "./jobs/feedback-auto-close.js";
import { warnIfInsecureDefaults } from "./handlers/feedback-loop.js";
import { getProactiveEngine } from "./proactive/engine.js";
import { verifyAccessToken } from "./auth/jwt.js";

import { eventBus, type TodoCreatedEvent } from "./lib/event-bus.js";
import { checkRateLimit, checkWsRateLimit } from "./middleware/rate-limit.js";
import { initSentry, captureException as sentryCaptureException } from "./lib/sentry.js";

const LOCAL_ONLY = process.env.GATEWAY_LOCAL_ONLY === "1";
if (LOCAL_ONLY) {
  if (
    process.env.RDS_HOST !== "127.0.0.1" ||
    process.env.RDS_PORT !== "55432" ||
    process.env.RDS_DATABASE !== "v2note_local_ready" ||
    process.env.RDS_SSL !== "false" ||
    !/^[a-f0-9]{64}$/.test(process.env.JWT_SECRET ?? "")
  ) {
    throw new Error("Local gateway configuration is invalid. Use gateway/scripts/start-local.mjs.");
  }
} else {
  config({ path: "../.env.local" });
  config({ path: ".env" });
}

const HOST = LOCAL_ONLY ? "127.0.0.1" : "0.0.0.0";
const PORT = parseInt(process.env.GATEWAY_PORT ?? "3001", 10);
const NUM_WORKERS = Math.min(
  parseInt(process.env.CLUSTER_WORKERS ?? "0", 10) || availableParallelism(),
  4, // 最多 4 worker
);

// ── Cluster mode ──
// 设置 NO_CLUSTER=1 禁用 cluster（开发模式）
if (cluster.isPrimary && !LOCAL_ONLY && process.env.NO_CLUSTER !== "1") {
  console.log(`[gateway] Primary ${process.pid}: forking ${NUM_WORKERS} workers`);
  for (let i = 0; i < NUM_WORKERS; i++) {
    cluster.fork();
  }
  cluster.on("exit", (worker, code) => {
    console.error(`[gateway] Worker ${worker.process.pid} died (code=${code}), restarting`);
    cluster.fork();
  });
} else {
  // Worker process or single-process mode
  startWorker();
}

async function startWorker() {

// ── Sentry 初始化 ──
if (!LOCAL_ONLY) await initSentry();

// ── Message types ──

type GatewayMessage =
  | { type: "auth"; payload: { token: string } }
  | { type: "process"; payload: ProcessPayload & { client_id?: string } }
  | { type: "chat.start"; payload: ChatStartPayload }
  | { type: "chat.message"; payload: { text: string; client_id?: string } }
  | { type: "chat.end"; payload: Record<string, never> }
  | { type: "todo.aggregate"; payload: Record<string, never> }
  | { type: "asr.start"; payload: { locationText?: string; mode?: ASRMode; notebook?: string; sourceContext?: "todo" | "timeline" | "chat" | "review"; saveAudio?: boolean; clientId?: string } }
  | { type: "asr.stop"; payload: { saveAudio?: boolean; forceCommand?: boolean } }
  | { type: "asr.cancel"; payload: Record<string, never> }
  | { type: "action.confirm_reply"; payload: { confirm_id: string; confirmed: boolean } }
  | { type: "todo.refine"; payload: { commands: any[]; modificationText: string } };

type GatewayResponse =
  | { type: "process.result"; payload: ProcessResult & { client_id?: string; original_text?: string } }
  | { type: "chat.chunk"; payload: { text: string } }
  | { type: "chat.ready"; payload: Record<string, never> }
  | { type: "chat.done"; payload: { full_text: string; text?: string; client_id?: string; cached?: boolean } }
  | { type: "todo.result"; payload: { diary_entry: string } }
  | { type: "asr.partial"; payload: { text: string; sentenceId: number } }
  | { type: "asr.sentence"; payload: { text: string; sentenceId: number; begin_time: number; end_time: number } }
  | { type: "asr.done"; payload: { transcript: string; recordId: string; duration: number } }
  | { type: "asr.error"; payload: { message: string } }
  | { type: "command.detected"; payload: { command: string; args: string[] } }
  | { type: "proactive.message"; payload: { text: string; action?: string } }
  | { type: "proactive.todo_nudge"; payload: { todoId: string; text: string; suggestion: string } }
  | { type: "proactive.morning_briefing"; payload: { text: string } }
  | { type: "proactive.relay_reminder"; payload: { text: string; count: number } }
  | { type: "proactive.evening_summary"; payload: { text: string } }
  | { type: "tool.status"; payload: { toolName: string; label: string; callId: string } }
  | { type: "tool.done"; payload: { toolName: string; callId: string; success: boolean; message: string; durationMs: number } }
  | { type: "auth.ok"; payload: { userId: string } }
  | { type: "action.result"; payload: { action: string; success: boolean; summary: string; todo_id?: string } }
  | { type: "todo.created"; payload: { todoId: string; text: string } }
  | { type: "error"; payload: { message: string } };

// ── HTTP Router ──

const router = new Router();

// Register all REST routes
registerDeviceRoutes(router);
registerRecordRoutes(router);
registerTranscriptRoutes(router);
registerTagRoutes(router);
registerTodoRoutes(router);
registerIdeaRoutes(router);
registerReviewRoutes(router);
registerStatsRoutes(router);
registerSkillRoutes(router);
registerExportRoutes(router);
registerSyncRoutes(router);
registerMemoryRoutes(router);
registerSoulRoutes(router);
registerDailyLoopRoutes(router);
registerGoalRoutes(router);
registerProfileRoutes(router);
registerNotebookRoutes(router);
registerMCPServerRoutes(router);
registerAuthRoutes(router);
registerReleaseRoutes(router);
registerCognitiveStatsRoutes(router);
registerIngestRoutes(router);
registerOnboardingRoutes(router);
registerTopicRoutes(router);
registerVocabularyRoutes(router);
registerNotificationRoutes(router);
registerChatRoutes(router);
registerWikiRoutes(router);
registerEventRoutes(router);
if (!LOCAL_ONLY) {
  registerFeedbackRoutes(router);
  registerIMRoutes(router);
  registerOpsRoutes(router);
  // ⚠️ 仅 ENABLE_E2E_HELPERS=1 时生效（spec: fix-oss-image-traffic-storm.md）
  registerTestHelperRoutes(router);

  // 多 worker 下由单条 SQL UPDATE 用 PG 行锁保证幂等。
  startStaleRecordSweeper();
  startFeedbackAutoCloseJob();
  warnIfInsecureDefaults();
}

// ── HTTP Server ──

function isLocalRequest(req: IncomingMessage): boolean {
  const host = req.headers.host?.toLowerCase();
  if (!host || !["127.0.0.1", "localhost"].some((name) =>
    host === `${name}:${PORT}` || (PORT === 80 && host === name)
  )) return false;

  const origin = req.headers.origin;
  if (!origin) return true;
  return /^(?:https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?|capacitor:\/\/localhost)$/i.test(origin);
}

const server = createServer(async (req, res) => {
  if (LOCAL_ONLY && !isLocalRequest(req)) {
    sendError(res, "Local gateway accepts only local requests", 403);
    return;
  }

  // CORS for all requests (including /health and non-router paths)
  if (handleCors(req, res)) return;

  const isHealthCheck = req.url === "/health";
  const clientIp = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim()
    ?? req.socket.remoteAddress ?? "unknown";
  // Loopback proxies share an address, and page startup sends a burst of requests.
  const rateResult = LOCAL_ONLY
    ? isHealthCheck
      ? checkRateLimit("local:http:health", 20, 10)
      : checkRateLimit("local:http:api", 120, 60)
    : checkRateLimit(clientIp);
  if (!rateResult.allowed) {
    const retryAfter = rateResult.retryAfter ?? 1;
    res.writeHead(429, {
      "Content-Type": "application/json",
      "Retry-After": String(retryAfter),
    });
    res.end(JSON.stringify({ error: "rate_limited", retryAfter }));
    return;
  }

  // Health check (before router for speed)
  if (isHealthCheck) {
    if (LOCAL_ONLY) {
      try {
        const probe = { text: "SELECT 1", query_timeout: 5000 };
        await getPool().query(probe);
      } catch (err) {
        console.error("[gateway] Local database health check failed:", err);
        sendJson(res, { status: "unavailable", error: "database_unavailable" }, 503);
        return;
      }
    }
    sendJson(res, { status: "ok", timestamp: tzNow().toISOString() });
    return;
  }

  // Sentry test endpoint (仅开发/测试环境)
  if (!LOCAL_ONLY && req.url === "/health/sentry-test" && process.env.SENTRY_DSN) {
    sentryCaptureException(new Error("Sentry test error from /health/sentry-test"));
    sendJson(res, { status: "ok", message: "Test error sent to Sentry" });
    return;
  }

  if (
    LOCAL_ONLY && req.method === "POST" &&
    new URL(req.url ?? "/", "http://127.0.0.1").pathname === "/api/v1/auth/send-email-code"
  ) {
    sendError(res, "Email delivery is disabled in the local gateway", 503);
    return;
  }

  // Try router (CORS already handled above)
  const handled = await router.handle(req, res);
  if (handled) return;

  // Legacy REST endpoint for process
  if (req.url === "/api/process" && req.method === "POST") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      try {
        const payload: ProcessPayload = JSON.parse(body);
        const result = await processEntry(payload);
        sendJson(res, result);
      } catch (err: any) {
        sendError(res, err.message, 500);
      }
    });
    return;
  }

  res.writeHead(404);
  res.end("Not Found");
});

// ── WebSocket Server ──

// wiki compile 等长时间任务需要更长超时
server.requestTimeout = 10 * 60 * 1000; // 10 min
server.headersTimeout = 10 * 60 * 1000 + 1000;
server.keepAliveTimeout = 10 * 60 * 1000;

const wss = new WebSocketServer({
  server,
  verifyClient: LOCAL_ONLY ? ({ req }: { req: IncomingMessage }) => isLocalRequest(req) : undefined,
});

// Map WebSocket connections to user IDs
const connectionUserMap = new Map<WebSocket, string>();
// 反向映射：userId → 当前活跃 ws（断连重连后自动更新）
const userToWsMap = new Map<string, WebSocket>();

function send(ws: WebSocket, msg: GatewayResponse) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

/** 向用户当前活跃的 WebSocket 发送消息（断连重连后自动切换到新连接） */
function sendToUser(userId: string, msg: GatewayResponse) {
  const ws = userToWsMap.get(userId);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

const proactiveEngine = LOCAL_ONLY ? null : getProactiveEngine();
proactiveEngine?.start().catch((err) => {
  console.error("[gateway] Proactive engine start failed:", err.message);
});

// 监听 todo.created 事件，通过 WS 通知对应客户端
eventBus.on("todo.created", (evt: TodoCreatedEvent) => {
  for (const [ws, uid] of connectionUserMap.entries()) {
    if (uid === evt.userId) {
      send(ws, {
        type: "todo.created",
        payload: { todoId: evt.todoId, text: evt.todoText },
      });
    }
  }
});

wss.on("connection", (ws) => {
  console.log("[gateway] Client connected");

  ws.on("message", async (raw, isBinary) => {
    // Binary frame: PCM audio data for ASR
    if (isBinary) {
      const userId = connectionUserMap.get(ws);
      if (userId) {
        sendAudioChunk(userId, Buffer.from(raw as Buffer), ws);
      }
      return;
    }

    let msg: GatewayMessage;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      send(ws, { type: "error", payload: { message: "Invalid JSON" } });
      return;
    }

    try {
      // ── auth 消息单独处理 ──
      if (msg.type === "auth") {
        try {
          const payload = verifyAccessToken(msg.payload.token);
          connectionUserMap.set(ws, payload.userId);
          userToWsMap.set(payload.userId, ws);
          console.log(`[gateway] WebSocket authenticated: user=${payload.userId}`);
          send(ws, { type: "auth.ok", payload: { userId: payload.userId } });

          proactiveEngine?.registerUser(payload.userId, ws);

        } catch {
          send(ws, { type: "error", payload: { message: "Authentication failed" } });
        }
        return;
      }

      // ── WebSocket 速率限制 ──
      const wsUserId = connectionUserMap.get(ws);
      if (wsUserId) {
        const wsRateResult = checkWsRateLimit(wsUserId);
        if (!wsRateResult.allowed) {
          send(ws, { type: "error", payload: { message: "rate_limited", code: "rate_limited", retryAfter: wsRateResult.retryAfter ?? 1 } as any });
          return;
        }
      }

      // ── 认证门控：非 auth 消息必须已认证，禁止游客操作 ──
      if (!connectionUserMap.has(ws)) {
        send(ws, { type: "error", payload: { message: "Not authenticated" } });
        return;
      }

      const authedUserId = connectionUserMap.get(ws)!;

      switch (msg.type) {
        case "process": {
          (msg.payload as any).userId = authedUserId;
          const result = await processEntry(msg.payload);
          const clientId = msg.payload.client_id;
          send(ws, {
            type: "process.result",
            payload: isValidClientId(clientId) ? {
              ...result,
              client_id: clientId,
              original_text: msg.payload.text,
            } : result,
          });
          break;
        }

        case "chat.start": {
          (msg.payload as any).userId = authedUserId;
          try {
            await initChat(msg.payload);
            send(ws, { type: "chat.ready", payload: {} });
          } catch (err: any) {
            console.error(`[gateway] chat.start init error:`, err.message);
            send(ws, { type: "error", payload: { message: "会话初始化失败" } });
          }
          break;
        }

        case "chat.message": {
          // 自动恢复：如果 session 不在 chat mode（断连重连后未 chat.start），自动初始化
          {
            const session = getSession(authedUserId);
            if (session.mode !== "chat") {
              console.log(`[chat] Auto-recovering chat session for user ${authedUserId}`);
              try {
                const todayStr = tzToday();
                await initChat({
                  deviceId: authedUserId,
                  userId: authedUserId,
                  mode: "command",
                  dateRange: { start: todayStr, end: todayStr },
                });
              } catch (err: any) {
                console.error(`[gateway] chat auto-recovery failed:`, err.message);
                send(ws, { type: "error", payload: { message: "会话恢复失败，请重新打开对话" } });
                break;
              }
            }
          }
          // ── client_id 幂等短路（fix-cold-resume-silent-loss §6）──
          // 同一 (userId, client_id) 的 chat.user 重复：
          //   - assistant 已配对 → 直接回放原 assistant 回复，不重新调 LLM（短路 chat.done）
          //   - assistant 未配对（上次 LLM 崩了）→ 跳过 user 持久化，但**继续走 LLM 生成 assistant**
          //     （A4 契约修正：原先错误地用 text="" + cached=true 短路，前端会留空泡泡）
          //
          // A2：client_id 必须通过格式校验；非法值视为未传，避免污染 DB。
          const rawClientId = msg.payload?.client_id;
          let clientId: string | null = null;
          if (rawClientId !== undefined && rawClientId !== null) {
            if (isValidClientId(rawClientId)) {
              clientId = rawClientId;
            } else {
              const preview: string =
                typeof rawClientId === "string"
                  ? (rawClientId as string).slice(0, 40)
                  : typeof rawClientId;
              console.warn(
                `[chat] invalid client_id rejected (user=${authedUserId}): ${preview}`,
              );
            }
          }

          // A4: 标志变量——user 命中但 assistant 未配对时跳过 user 持久化
          let skipUserPersist = false;
          if (clientId) {
            try {
              const cached = await findCachedChatReply(authedUserId, clientId);
              if (cached && cached.hasAssistantReply) {
                // 配对成功 → 直接短路，不再走 LLM
                sendToUser(authedUserId, {
                  type: "chat.done",
                  payload: {
                    full_text: cached.text,
                    text: cached.text,
                    client_id: clientId,
                    cached: true,
                  },
                });
                break;
              }
              if (cached && !cached.hasAssistantReply) {
                console.warn(
                  `[chat] idempotency hit user but no assistant reply, resuming LLM (client_id=${clientId})`,
                );
                skipUserPersist = true;
              }
            } catch (e: any) {
              console.warn(`[chat] idempotency lookup failed: ${e.message}`);
            }
          }

          // 持久化用户消息（先于 AI 处理）；client_id 一同写入。
          // A4：若 user 已存在（skipUserPersist=true），跳过写入避免重复。
          if (!skipUserPersist && authedUserId && msg.payload.text) {
            chatMessageRepo.saveMessage(
              authedUserId,
              "user",
              msg.payload.text,
              undefined,
              clientId,
            ).catch(e =>
              console.warn(`[chat] Failed to persist user msg: ${e.message}`),
            );
            // 即时记忆触发：关键词快筛 + 异步 maybeCreateMemory
            if (shouldTriggerMemory(msg.payload.text)) {
              const session = getSession(authedUserId);
              const todayStr = tzToday();
              session.memoryManager.maybeCreateMemory(
                authedUserId, msg.payload.text, todayStr, authedUserId,
              ).catch(e => console.warn(`[chat] Memory trigger failed: ${e.message}`));
            }
          }
          const chatUserId = authedUserId;
          let fullText = "";
          try {
            // 给 AI 看的消息附带时间戳，便于区分消息时序（DB 存原文，不污染持久化）
            const userTime = toLocalDateTime(tzNow());
            const textForAI = `[${userTime}] ${msg.payload.text}`;
            const stream = await sendChatMessage(
              chatUserId,
              textForAI,
            );
            // 使用 sendToUser 替代 send(ws)：断连重连后自动切换到新连接
            await iterateStreamWithTimeout(stream, (chunk) => {
              if (chunk.startsWith("\x00TOOL_STATUS:")) {
                const parts = chunk.slice(13).split(":", 3);
                sendToUser(chatUserId, { type: "tool.status", payload: { toolName: parts[0], label: parts[1], callId: parts[2] ?? "" } });
                return;
              }
              if (chunk.startsWith("\x00TOOL_DONE:")) {
                const parts = chunk.slice(11).split(":", 5);
                sendToUser(chatUserId, { type: "tool.done", payload: {
                  toolName: parts[0], callId: parts[1] ?? "",
                  success: parts[2] === "true", message: parts[3] ?? "",
                  durationMs: parseInt(parts[4] ?? "0", 10),
                } });
                return;
              }
              fullText += chunk;
              sendToUser(chatUserId, { type: "chat.chunk", payload: { text: chunk } });
            });
          } catch (streamErr: any) {
            console.error(`[gateway] chat.message stream error:`, streamErr.message);
            if (!fullText) fullText = "抱歉，出了点问题，请稍后再试。";
          }
          const session = getSession(chatUserId);
          session.context.addMessage({ role: "assistant", content: fullText });
          sendToUser(chatUserId, {
            type: "chat.done",
            payload: {
              full_text: fullText,
              ...(clientId ? { client_id: clientId } : {}),
            },
          });
          // 持久化 AI 回复（异步）
          if (fullText && authedUserId) {
            chatMessageRepo.saveMessage(authedUserId, "assistant", fullText).catch(e =>
              console.warn(`[chat] Failed to persist assistant msg: ${e.message}`),
            );
            // 异步检查并执行压缩（不阻塞响应）
            maybeCompress(authedUserId)
              .then(() => rebuildSystemPrompt(authedUserId))
              .catch(() => {});
          }
          break;
        }

        case "chat.end": {
          await endChat(authedUserId);
          send(ws, { type: "chat.done", payload: { full_text: "" } });
          break;
        }

        case "todo.aggregate": {
          const result = await aggregateTodos(authedUserId, authedUserId);
          send(ws, { type: "todo.result", payload: result });
          break;
        }

        case "asr.start": {
          console.log(`[asr.start] notebook=${msg.payload.notebook}, mode=${msg.payload.mode}, sourceContext=${msg.payload.sourceContext}`);
          await startASR(ws, authedUserId, msg.payload.locationText, msg.payload.mode, msg.payload.notebook, authedUserId, msg.payload.sourceContext, msg.payload.saveAudio, msg.payload.clientId);
          break;
        }

        case "asr.stop": {
          await stopASR(ws, authedUserId, msg.payload.saveAudio, msg.payload.forceCommand);
          break;
        }

        case "asr.cancel": {
          cancelASR(authedUserId, ws);
          break;
        }

        case "todo.refine": {
          try {
            const refined = await refineTodoCommands(msg.payload.commands, msg.payload.modificationText);
            send(ws, { type: "process.result", payload: { todo_commands: refined, voice_intent_type: "action" } });
          } catch (err: any) {
            console.error(`[gateway] todo.refine error:`, err.message);
            send(ws, { type: "error", payload: { message: `修改失败: ${err.message}` } });
          }
          break;
        }

        case "action.confirm_reply": {
          const { confirm_id, confirmed } = msg.payload;
          const session = getSession(authedUserId);
          const pending = session.pendingConfirms.get(confirm_id);

          if (!pending) {
            send(ws, { type: "action.result", payload: { action: "unknown", success: false, summary: "确认已过期或不存在" } });
            break;
          }

          if (Date.now() > pending.expiresAt) {
            session.pendingConfirms.delete(confirm_id);
            send(ws, { type: "action.result", payload: { action: pending.action, success: false, summary: "确认已超时，操作未执行" } });
            break;
          }

          session.pendingConfirms.delete(confirm_id);

          if (!confirmed) {
            send(ws, { type: "action.result", payload: { action: pending.action, success: false, summary: "已取消" } });
            break;
          }

          if (pending.action === "delete_todo" && pending.todoId) {
            try {
              const todo = await todoRepo.findById(pending.todoId);
              await todoRepo.update(pending.todoId, { done: true });
              const text = todo?.text?.slice(0, 30) ?? pending.todoId;
              send(ws, { type: "action.result", payload: { action: "delete_todo", success: true, summary: `已取消「${text}」`, todo_id: pending.todoId } });
            } catch (err: any) {
              send(ws, { type: "action.result", payload: { action: "delete_todo", success: false, summary: `删除失败: ${err.message}` } });
            }
          } else {
            send(ws, { type: "action.result", payload: { action: pending.action, success: false, summary: `暂不支持 ${pending.action} 的确认操作` } });
          }
          break;
        }

        default:
          send(ws, {
            type: "error",
            payload: { message: `Unknown message type: ${(msg as any).type}` },
          });
      }
    } catch (err: any) {
      console.error(`[gateway] Error handling ${msg.type}:`, err);
      sentryCaptureException(err, { wsMessageType: msg.type, userId: connectionUserMap.get(ws) });
      send(ws, { type: "error", payload: { message: err.message } });
    }
  });

  ws.on("close", () => {
    // Cleanup ASR session on disconnect
    const userId = connectionUserMap.get(ws);
    if (userId) {
      cancelASR(userId, ws);
      // 仅当 userToWsMap 指向本连接时才清除（新连接可能已覆盖）
      if (userToWsMap.get(userId) === ws) {
        userToWsMap.delete(userId);
      }
    }
    connectionUserMap.delete(ws);
    proactiveEngine?.unregisterByWs(ws);
    console.log("[gateway] Client disconnected");
  });
});

// ── Start ──

server.listen(PORT, HOST, () => {
  const pid = process.pid;
  const mode = cluster.isWorker ? `Worker ${pid}` : `Single ${pid}`;
  console.log(`[gateway] ${mode}: v2note Dialog Gateway on port ${PORT}`);
  console.log(`[gateway] WebSocket: ws://${HOST}:${PORT}`);
  console.log(`[gateway] REST API: http://${HOST}:${PORT}/api/v1/`);
  console.log(`[gateway] Health: http://${HOST}:${PORT}/health`);
});

} // end startWorker
