/**
 * IM 消息处理器 — 入站消息核心逻辑
 * spec: im-gateway.md 场景 1.2 / 1.3 / 1.5 / 1.6 / 2.1-2.3
 *
 * 数据流：InboundMessage → 解析绑定关系 → 创建 Record → processEntry()
 */

import type { InboundMessage, IMAdapter, SendResult } from "./types.js";
import { isValidBindingCode } from "./binding-code.js";
import { messageRateLimiter, type RateLimiter } from "./rate-limiter.js";
import { bindingBruteForceGuard, type BruteForceGuard } from "./brute-force-guard.js";
import * as imBindingRepo from "../db/repositories/im-binding.js";
import * as imBindingCodeRepo from "../db/repositories/im-binding-code.js";

/** 支持的消息类型 */
const SUPPORTED_MESSAGE_TYPES = new Set(['text', 'voice', 'image']);

/** 消息最大长度 */
const MAX_TEXT_LENGTH = 5000;

/** 消息处理结果 */
export interface HandleResult {
  action: 'binding_success' | 'binding_expired' | 'binding_already_bound' |
          'binding_guide' | 'brute_force_locked' | 'rate_limited' |
          'message_captured' | 'unsupported_type' | 'text_truncated' |
          'command_todo' | 'command_today' | 'command_ask';
  replyText: string;
  userId?: string;
  recordCreated?: boolean;
}

export interface MessageHandlerDeps {
  rateLimiter?: RateLimiter;
  bruteForceGuard?: BruteForceGuard;
  createRecord?: (params: {
    userId: string;
    text: string;
    source: string;
    sourceContext: string;
    audioUrl?: string;
    metadata?: Record<string, unknown>;
  }) => Promise<{ id: string }>;
  processEntry?: (params: {
    text: string;
    userId: string;
    deviceId: string;
    recordId: string;
    sourceContext: string;
  }) => Promise<unknown>;
  createTodo?: (params: {
    userId: string;
    text: string;
  }) => Promise<{ id: string }>;
}

/**
 * 处理入站 IM 消息
 *
 * 逻辑分支：
 * 1. 查找绑定关系
 *    - 未绑定 → 检查是否为绑定码 → 执行绑定 / 返回引导
 *    - 已绑定 → 创建 Record → processEntry()
 */
export async function handleInboundMessage(
  msg: InboundMessage,
  deps: MessageHandlerDeps = {},
): Promise<HandleResult> {
  const guard = deps.bruteForceGuard ?? bindingBruteForceGuard;
  const limiter = deps.rateLimiter ?? messageRateLimiter;
  const guardKey = `${msg.platform}:${msg.platformUid}`;

  // 1. 查找绑定关系
  const binding = await imBindingRepo.findByPlatformUid(msg.platform, msg.platformUid);

  if (!binding) {
    // 未绑定 — 检查是否为绑定码
    return handleUnboundMessage(msg, guard, guardKey);
  }

  // 2. 已绑定 — 消息捕获
  return handleBoundMessage(msg, binding.user_id, limiter, deps);
}

/** 处理未绑定用户的消息 */
async function handleUnboundMessage(
  msg: InboundMessage,
  guard: BruteForceGuard,
  guardKey: string,
): Promise<HandleResult> {
  const text = msg.text.trim();

  // 非文字消息 → 引导绑定
  if (msg.messageType !== 'text' || !text) {
    return {
      action: 'binding_guide',
      replyText: '你还没有绑定 V2Note 账户。请在 App → 设置 → IM 绑定 中获取绑定码，然后发给我。',
    };
  }

  // 检查是否像绑定码格式
  if (!isValidBindingCode(text)) {
    return {
      action: 'binding_guide',
      replyText: '你还没有绑定 V2Note 账户。请在 App → 设置 → IM 绑定 中获取绑定码，然后发给我。',
    };
  }

  // 暴力破解检查
  const guardResult = guard.check(guardKey);
  if (!guardResult.allowed) {
    const minutes = Math.ceil(guardResult.retryAfterMs / 60_000);
    return {
      action: 'brute_force_locked',
      replyText: `尝试次数过多，已锁定，请 ${minutes} 分钟后再试。`,
    };
  }

  // 记录尝试
  guard.recordAttempt(guardKey);

  // 查找有效绑定码
  const codeRecord = await imBindingCodeRepo.findValidCode(text);
  if (!codeRecord) {
    return {
      action: 'binding_expired',
      replyText: '绑定码已过期，请在 App 内重新获取',
    };
  }

  // 检查该平台账号是否已绑定其他用户
  const existingBinding = await imBindingRepo.findByPlatformUid(msg.platform, msg.platformUid);
  if (existingBinding && existingBinding.user_id !== codeRecord.user_id) {
    return {
      action: 'binding_already_bound',
      replyText: '此 Telegram 账号已绑定到其他 V2Note 用户，请先在原账户中解除绑定',
    };
  }

  // 原子消费绑定码（防并发）
  const consumed = await imBindingCodeRepo.markUsed(codeRecord.id);
  if (!consumed) {
    return {
      action: 'binding_expired',
      replyText: '绑定码已失效，请在 App 内重新获取',
    };
  }

  await imBindingRepo.create({
    user_id: codeRecord.user_id,
    platform: msg.platform,
    platform_uid: msg.platformUid,
    platform_chat_id: msg.chatId,
  });

  // 重置暴力破解计数
  guard.reset(guardKey);

  return {
    action: 'binding_success',
    replyText: '绑定成功！你现在可以直接发消息给我，内容将自动记录到念念有路。',
    userId: codeRecord.user_id,
  };
}

/** 处理已绑定用户的消息 */
async function handleBoundMessage(
  msg: InboundMessage,
  userId: string,
  limiter: RateLimiter,
  deps: MessageHandlerDeps,
): Promise<HandleResult> {
  // 已绑定用户发送绑定码格式的消息 → 提示已绑定
  if (msg.messageType === 'text' && isValidBindingCode(msg.text.trim())) {
    return {
      action: 'binding_already_bound',
      replyText: '此账号已绑定 V2Note，无需重复绑定。如需更换账户，请先在 App 内解除绑定。',
      userId,
    };
  }

  // 限流检查
  if (!limiter.check(userId)) {
    return {
      action: 'rate_limited',
      replyText: '消息太频繁，请稍后再试。',
    };
  }

  // 命令解析（/todo, /today, /ask）
  if (msg.messageType === 'text' && msg.text.startsWith('/')) {
    const commandResult = await handleCommand(msg.text, userId, deps);
    if (commandResult) return commandResult;
  }

  // 不支持的消息类型
  if (!SUPPORTED_MESSAGE_TYPES.has(msg.messageType)) {
    return {
      action: 'unsupported_type',
      replyText: '暂不支持此类型消息，请发送文字、语音或图片',
    };
  }

  // 文本截断
  let text = msg.text;
  let truncated = false;
  if (text.length > MAX_TEXT_LENGTH) {
    text = text.slice(0, MAX_TEXT_LENGTH);
    truncated = true;
  }

  // 附加引用消息到 metadata
  const metadata: Record<string, unknown> = {
    platform: msg.platform,
    platform_uid: msg.platformUid,
    chat_id: msg.chatId,
    chat_type: msg.chatType,
    message_type: msg.messageType,
  };
  if (msg.replyToText) {
    metadata.reply_to_text = msg.replyToText;
  }
  if (msg.mediaUrls?.length) {
    metadata.media_urls = msg.mediaUrls;
  }

  // 创建 Record 并调用 processEntry
  if (deps.createRecord) {
    const record = await deps.createRecord({
      userId,
      text,
      source: msg.messageType === 'voice' ? 'voice' : msg.messageType === 'image' ? 'image' : 'text',
      sourceContext: 'im',
      audioUrl: msg.messageType === 'voice' ? msg.mediaUrls?.[0] : undefined,
      metadata,
    });

    // 同步等待 processEntry（IM 消息没有 audio_path 兜底，必须确保文本被处理）
    if (deps.processEntry) {
      try {
        await deps.processEntry({
          text,
          userId,
          deviceId: userId, // IM 消息没有 deviceId，用 userId 代替
          recordId: record.id,
          sourceContext: 'im',
        });
      } catch (err: any) {
        console.error(`[im-handler] processEntry failed for record ${record.id}:`, err);
        // processEntry 失败不影响回复（Record 已创建，后续可手动重试）
      }
    }
  }

  // 构造回复
  if (truncated) {
    return {
      action: 'text_truncated',
      replyText: '✓ 已记录（消息过长，仅记录前 5000 字）',
      userId,
      recordCreated: true,
    };
  }

  const replyMap: Record<string, string> = {
    text: '✓ 已记录',
    voice: '✓ 语音已收到，正在处理',
    image: '✓ 图片已记录',
  };

  return {
    action: 'message_captured',
    replyText: replyMap[msg.messageType] ?? '✓ 已记录',
    userId,
    recordCreated: true,
  };
}

/** 解析并执行命令 */
async function handleCommand(
  text: string,
  userId: string,
  deps: MessageHandlerDeps,
): Promise<HandleResult | null> {
  const trimmed = text.trim();

  // /todo <内容>
  const todoMatch = trimmed.match(/^\/todo\s+(.+)/s);
  if (todoMatch) {
    const todoText = todoMatch[1].trim();
    if (deps.createTodo) {
      try {
        await deps.createTodo({ userId, text: todoText });
      } catch (err: any) {
        console.error(`[im-handler] createTodo failed:`, err);
        return {
          action: 'command_todo',
          replyText: `待办创建失败: ${err.message}`,
          userId,
        };
      }
    }
    return {
      action: 'command_todo',
      replyText: `✓ 待办已创建：${todoText}`,
      userId,
    };
  }

  // /today
  if (trimmed === '/today') {
    return {
      action: 'command_today',
      replyText: '今日摘要功能将在 Phase 2 实现',
      userId,
    };
  }

  // /ask <问题>
  const askMatch = trimmed.match(/^\/ask\s+(.+)/s);
  if (askMatch) {
    return {
      action: 'command_ask',
      replyText: '参谋 AI 对话功能将在 Phase 2 实现',
      userId,
    };
  }

  // 未知命令 → 不拦截，当作普通消息处理
  return null;
}
