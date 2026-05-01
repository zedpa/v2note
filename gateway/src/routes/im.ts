/**
 * IM 平台网关路由
 * spec: im-gateway.md Phase 1
 *
 * - POST /api/v1/im/binding/code — 生成绑定码
 * - GET  /api/v1/im/bindings — 查询绑定状态
 * - DELETE /api/v1/im/bindings/:platform — 解除绑定
 * - POST /api/v1/im/webhook/telegram — Telegram Webhook
 */

import type { Router } from "../router.js";
import { readBody, sendJson, sendError } from "../lib/http-helpers.js";
import { getAuthContext } from "../auth/middleware.js";
import { generateBindingCode } from "../im/binding-code.js";
import * as imBindingRepo from "../db/repositories/im-binding.js";
import * as imBindingCodeRepo from "../db/repositories/im-binding-code.js";
import { handleInboundMessage, type MessageHandlerDeps } from "../im/message-handler.js";
import { parseTelegramUpdate, type TelegramUpdate } from "../im/telegram-adapter.js";
import { adapterRegistry } from "../im/adapter-registry.js";
import type { IMPlatform, InboundMessage } from "../im/types.js";
import { recordRepo, todoRepo, transcriptRepo, summaryRepo } from "../db/repositories/index.js";
import { processEntry } from "../handlers/process.js";

/** 生产环境依赖注入 */
const productionDeps: MessageHandlerDeps = {
  createRecord: async (params) => {
    // source 映射：IM 的 'text' → DB 的 'manual'，voice/image 直接对应
    const sourceMap: Record<string, string> = { text: 'manual', voice: 'voice', image: 'image' };
    const record = await recordRepo.create({
      user_id: params.userId,
      source: sourceMap[params.source] ?? 'manual',
      source_type: 'think',
      status: 'uploaded',
      location_text: `via ${params.metadata?.platform ?? 'im'}`,
    });

    // 创建 transcript + summary（与 ingest.ts 文本路径一致）
    if (params.text) {
      await transcriptRepo.create({ record_id: record.id, text: params.text });
      await summaryRepo.create({ record_id: record.id, short_summary: params.text.slice(0, 200) });
    }

    return { id: record.id };
  },
  processEntry: async (params) => {
    await processEntry({
      text: params.text,
      userId: params.userId,
      deviceId: params.deviceId,
      recordId: params.recordId,
      sourceContext: params.sourceContext as any,
    });
  },
  createTodo: async (params) => {
    const todo = await todoRepo.create({
      user_id: params.userId,
      text: params.text,
    });
    return { id: todo.id };
  },
};

const VALID_PLATFORMS: IMPlatform[] = ['telegram', 'wechat_mp', 'feishu', 'dingtalk', 'discord'];

export function registerIMRoutes(router: Router): void {
  /**
   * POST /api/v1/im/binding/code
   * 生成绑定码（需要 JWT 鉴权）
   * Body: { platform: IMPlatform }
   */
  router.post("/api/v1/im/binding/code", async (req, res) => {
    const auth = getAuthContext(req);
    const body = await readBody<{ platform?: string; _testExpiresInSeconds?: number }>(req);

    if (!body.platform || !VALID_PLATFORMS.includes(body.platform as IMPlatform)) {
      sendError(res, "Invalid platform", 400);
      return;
    }

    const platform = body.platform as IMPlatform;

    // 检查是否已绑定该平台
    const existing = await imBindingRepo.findByUserAndPlatform(auth.userId, platform);
    if (existing) {
      sendError(res, "该平台已绑定，请先解除绑定", 409);
      return;
    }

    // 作废旧的未使用绑定码
    await imBindingCodeRepo.invalidateUserCodes(auth.userId, platform);

    // 生成新绑定码（默认 5 分钟有效，测试环境可覆盖）
    const code = generateBindingCode();
    const ttlMs = (process.env.NODE_ENV !== 'production' && typeof body._testExpiresInSeconds === 'number')
      ? body._testExpiresInSeconds * 1000
      : 5 * 60 * 1000;
    const expiresAt = new Date(Date.now() + ttlMs);

    await imBindingCodeRepo.create({
      user_id: auth.userId,
      platform,
      code,
      expires_at: expiresAt,
    });

    sendJson(res, {
      code,
      expiresAt: expiresAt.toISOString(),
    });
  });

  /**
   * GET /api/v1/im/bindings
   * 查询用户所有 IM 绑定（需要 JWT 鉴权）
   */
  router.get("/api/v1/im/bindings", async (req, res) => {
    const auth = getAuthContext(req);
    const bindings = await imBindingRepo.findByUser(auth.userId);

    sendJson(res, {
      bindings: bindings.map(b => ({
        platform: b.platform,
        platformUid: b.platform_uid,
        boundAt: b.bound_at,
      })),
    });
  });

  /**
   * DELETE /api/v1/im/bindings/:platform
   * 解除绑定（需要 JWT 鉴权）
   */
  router.delete("/api/v1/im/bindings/:platform", async (req, res, params) => {
    const auth = getAuthContext(req);
    const platform = params.platform;

    if (!VALID_PLATFORMS.includes(platform as IMPlatform)) {
      sendError(res, "Invalid platform", 400);
      return;
    }

    const deleted = await imBindingRepo.deleteByUserAndPlatform(auth.userId, platform);
    if (!deleted) {
      sendError(res, "未找到该平台的绑定", 404);
      return;
    }

    // 尝试通知 Bot（非阻塞）
    const adapter = adapterRegistry.get(platform as IMPlatform);
    if (adapter && deleted.platform_chat_id) {
      adapter.send(deleted.platform_chat_id, {
        text: '已解除绑定，后续消息将不再同步',
      }).catch(err => {
        console.warn(`[im-routes] Failed to notify bot on unbind: ${err.message}`);
      });
    }

    sendJson(res, { ok: true });
  });

  /**
   * POST /api/v1/im/webhook/telegram
   * Telegram Webhook 端点（不走 JWT 鉴权）
   *
   * 支持两种格式：
   * 1. Telegram 原生 Update 格式（生产环境）：{ update_id, message: {...} }
   * 2. 简化格式（E2E 测试）：{ platformUid, chatId, text, messageType, chatType }
   */
  router.post("/api/v1/im/webhook/telegram", async (req, res) => {
    const body = await readBody<any>(req);

    let msg: InboundMessage | null;

    if (body.update_id) {
      // Telegram 原生格式
      msg = parseTelegramUpdate(body as TelegramUpdate);
    } else if (body.platformUid && body.chatId && process.env.NODE_ENV !== 'production') {
      // 简化测试格式（仅非生产环境） → 直接构造 InboundMessage
      msg = {
        platform: 'telegram',
        platformUid: body.platformUid,
        chatId: body.chatId,
        chatType: body.chatType ?? 'dm',
        text: body.text ?? '',
        messageType: body.messageType ?? 'text',
        mediaUrls: body.mediaUrls,
        replyToText: body.replyToText,
        raw: body,
      };
    } else {
      sendError(res, "Invalid update", 400);
      return;
    }

    if (!msg) {
      // 无需处理（如 channel 消息、bot 自身消息）
      sendJson(res, { ok: true });
      return;
    }

    try {
      const result = await handleInboundMessage(msg, productionDeps);

      // 通过 Telegram 适配器回复（非阻塞）
      const adapter = adapterRegistry.get('telegram');
      if (adapter) {
        adapter.send(msg.chatId, { text: result.replyText }).catch(err => {
          console.warn(`[im-webhook] Reply failed: ${err.message}`);
        });
      }

      // 返回 reply 供测试验证，Telegram 只关心 200 状态码
      sendJson(res, { ok: true, reply: result.replyText });
    } catch (err: any) {
      console.error(`[im-webhook] handleInboundMessage failed:`, err);
      // Telegram 要求 webhook 返回 200，否则会重试
      sendJson(res, { ok: true });
    }
  });
}
