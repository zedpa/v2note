/**
 * IM 平台网关 — 类型定义
 * spec: im-gateway.md Phase 1
 */

/** 支持的 IM 平台类型 */
export type IMPlatform = 'telegram' | 'wechat_mp' | 'feishu' | 'dingtalk' | 'discord';

/** 入站消息（平台 → V2Note） */
export interface InboundMessage {
  platform: IMPlatform;
  platformUid: string;       // 平台侧用户唯一 ID
  chatId: string;             // 会话 ID（DM 或群组）
  chatType: 'dm' | 'group';
  text: string;
  messageType: 'text' | 'voice' | 'image' | 'document' | 'sticker' | 'video' | 'location' | 'unknown';
  mediaUrls?: string[];       // 平台侧媒体 URL（需同步下载转存）
  replyToText?: string;       // 引用消息内容
  raw: unknown;               // 平台原始事件对象
}

/** 出站消息（V2Note → 平台） */
export interface OutboundMessage {
  text: string;
  parseMode?: 'markdown' | 'html' | 'plain';
  replyButtons?: Array<{ label: string; payload: string }>;
}

/** 发送结果 */
export interface SendResult {
  success: boolean;
  messageId?: string;
  error?: string;
}

/**
 * IM 平台适配器接口
 * 所有平台（Telegram / 飞书 / 钉钉等）实现此接口
 */
export interface IMAdapter {
  readonly platform: IMPlatform;

  /** 连接平台（启动 Webhook/长轮询/WebSocket） */
  connect(): Promise<void>;

  /** 断开连接并清理资源 */
  disconnect(): Promise<void>;

  /** 注册消息处理回调 */
  onMessage(handler: (msg: InboundMessage) => Promise<void>): void;

  /** 发送消息到指定会话 */
  send(chatId: string, content: OutboundMessage): Promise<SendResult>;
}

/** 绑定记录 */
export interface IMBinding {
  id: string;
  user_id: string;
  platform: string;
  platform_uid: string;
  platform_chat_id: string | null;
  bound_at: string;
}

/** 绑定码记录 */
export interface IMBindingCode {
  id: string;
  user_id: string;
  platform: string;
  code: string;
  expires_at: string;
  used: boolean;
  created_at: string;
}
