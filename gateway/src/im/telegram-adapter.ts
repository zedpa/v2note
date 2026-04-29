/**
 * Telegram 适配器 — Webhook 模式
 * spec: im-gateway.md Phase 1
 *
 * 将 Telegram Webhook 事件转化为 InboundMessage 标准格式
 */

import type { IMAdapter, IMPlatform, InboundMessage, OutboundMessage, SendResult } from "./types.js";

/** Telegram Webhook 事件中的 Message 对象（简化版） */
export interface TelegramMessage {
  message_id: number;
  from?: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    username?: string;
  };
  chat: {
    id: number;
    type: 'private' | 'group' | 'supergroup' | 'channel';
  };
  text?: string;
  caption?: string;
  voice?: { file_id: string; duration: number };
  photo?: Array<{ file_id: string; width: number; height: number }>;
  document?: { file_id: string; file_name?: string };
  sticker?: { file_id: string };
  video?: { file_id: string };
  location?: { latitude: number; longitude: number };
  reply_to_message?: TelegramMessage;
}

/** Telegram Webhook Update 对象 */
export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

/**
 * 解析 Telegram 消息类型
 */
function parseMessageType(msg: TelegramMessage): InboundMessage['messageType'] {
  if (msg.voice) return 'voice';
  if (msg.photo) return 'image';
  if (msg.document) return 'document';
  if (msg.sticker) return 'sticker';
  if (msg.video) return 'video';
  if (msg.location) return 'location';
  if (msg.text !== undefined) return 'text';
  return 'unknown';
}

/**
 * 解析 Telegram 消息的媒体 URL（file_id，需后续通过 Bot API 获取实际 URL）
 */
function parseMediaFileIds(msg: TelegramMessage): string[] {
  if (msg.voice) return [msg.voice.file_id];
  if (msg.photo && msg.photo.length > 0) {
    // 取最大分辨率的图片
    const largest = msg.photo[msg.photo.length - 1];
    return [largest.file_id];
  }
  if (msg.document) return [msg.document.file_id];
  return [];
}

/**
 * 将 Telegram Update 转化为标准 InboundMessage
 * 返回 null 表示无需处理（如 channel 消息、Bot 自身消息等）
 */
export function parseTelegramUpdate(update: TelegramUpdate): InboundMessage | null {
  const msg = update.message;
  if (!msg) return null;

  // 忽略 Bot 自身消息
  if (msg.from?.is_bot) return null;

  // 忽略 channel 消息
  if (msg.chat.type === 'channel') return null;

  const messageType = parseMessageType(msg);
  const chatType = msg.chat.type === 'private' ? 'dm' : 'group';

  return {
    platform: 'telegram',
    platformUid: String(msg.from?.id ?? 0),
    chatId: String(msg.chat.id),
    chatType,
    text: msg.text ?? msg.caption ?? '',
    messageType,
    mediaUrls: parseMediaFileIds(msg),
    replyToText: msg.reply_to_message?.text ?? msg.reply_to_message?.caption,
    raw: update,
  };
}

/**
 * Telegram 适配器
 *
 * MVP 阶段使用 Webhook 模式：Telegram 将消息 POST 到我们的 endpoint，
 * 我们在 route handler 中调用 parseTelegramUpdate + messageHandler。
 * connect()/disconnect() 在 MVP 中只是 placeholder。
 * send() 调用 Telegram Bot API 发送消息。
 */
export class TelegramAdapter implements IMAdapter {
  readonly platform: IMPlatform = 'telegram';
  private messageHandler: ((msg: InboundMessage) => Promise<void>) | null = null;
  private readonly botToken: string;
  private readonly apiBase: string;

  constructor(botToken?: string, apiBase?: string) {
    this.botToken = botToken ?? process.env.TELEGRAM_BOT_TOKEN ?? '';
    this.apiBase = apiBase ?? `https://api.telegram.org/bot${this.botToken}`;
  }

  async connect(): Promise<void> {
    // Webhook 模式下，connect 不需要做什么
    // 实际部署时，可在此设置 Webhook URL
    console.log('[telegram] Adapter connected (webhook mode)');
  }

  async disconnect(): Promise<void> {
    this.messageHandler = null;
    console.log('[telegram] Adapter disconnected');
  }

  onMessage(handler: (msg: InboundMessage) => Promise<void>): void {
    this.messageHandler = handler;
  }

  async send(chatId: string, content: OutboundMessage): Promise<SendResult> {
    if (!this.botToken) {
      return { success: false, error: 'TELEGRAM_BOT_TOKEN not configured' };
    }

    try {
      const body: Record<string, unknown> = {
        chat_id: chatId,
        text: content.text,
      };

      if (content.parseMode === 'markdown') {
        body.parse_mode = 'MarkdownV2';
      } else if (content.parseMode === 'html') {
        body.parse_mode = 'HTML';
      }

      // 快捷回复按钮
      if (content.replyButtons?.length) {
        body.reply_markup = {
          inline_keyboard: [
            content.replyButtons.map(btn => ({
              text: btn.label,
              callback_data: btn.payload,
            })),
          ],
        };
      }

      const response = await fetch(`${this.apiBase}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errText = await response.text();
        return { success: false, error: `Telegram API error: ${response.status} ${errText}` };
      }

      const result = await response.json() as { ok: boolean; result?: { message_id: number } };
      return {
        success: result.ok,
        messageId: result.result?.message_id ? String(result.result.message_id) : undefined,
      };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /** Webhook 入口：供路由调用，将 Telegram Update 传入消息处理管线 */
  async handleWebhook(update: TelegramUpdate): Promise<void> {
    const msg = parseTelegramUpdate(update);
    if (!msg) return;

    if (this.messageHandler) {
      await this.messageHandler(msg);
    }
  }
}
