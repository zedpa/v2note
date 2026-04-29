/**
 * IM 平台网关 — Phase 1 单元测试
 * spec: im-gateway.md
 *
 * 覆盖模块：
 * - AdapterRegistry: 适配器注册/获取/连接
 * - RateLimiter: 消息限流
 * - BruteForceGuard: 绑定码暴力破解防护
 * - bindingCode: 生成 + 格式验证
 * - parseTelegramUpdate: Telegram 消息解析
 * - handleInboundMessage: 核心消息处理逻辑
 * - IM 路由: 绑定码生成/查询/解除/Webhook
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock 依赖 ──

vi.mock("../db/pool.js", () => ({
  query: vi.fn().mockResolvedValue([]),
  queryOne: vi.fn().mockResolvedValue(null),
  execute: vi.fn().mockResolvedValue(0),
  getPool: vi.fn(),
}));

vi.mock("../db/repositories/im-binding.js", () => ({
  findByPlatformUid: vi.fn().mockResolvedValue(null),
  findByUser: vi.fn().mockResolvedValue([]),
  findByUserAndPlatform: vi.fn().mockResolvedValue(null),
  create: vi.fn().mockResolvedValue({
    id: "bind-1", user_id: "user-1", platform: "telegram",
    platform_uid: "tg-123", platform_chat_id: "chat-123", bound_at: "2026-04-29T00:00:00.000Z",
  }),
  deleteByUserAndPlatform: vi.fn().mockResolvedValue(null),
}));

vi.mock("../db/repositories/im-binding-code.js", () => ({
  findValidCode: vi.fn().mockResolvedValue(null),
  create: vi.fn().mockResolvedValue({
    id: "code-1", user_id: "user-1", platform: "telegram",
    code: "ABCD1234", expires_at: "2026-04-29T00:05:00.000Z", used: false,
    created_at: "2026-04-29T00:00:00.000Z",
  }),
  markUsed: vi.fn().mockResolvedValue(true),
  invalidateUserCodes: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../auth/jwt.js", () => ({
  signAccessToken: vi.fn().mockReturnValue("mock-access-token"),
  verifyAccessToken: vi.fn().mockReturnValue({ userId: "user-1" }),
}));

vi.mock("../im/adapter-registry.js", () => {
  const mockAdapter = {
    platform: "telegram" as const,
    send: vi.fn().mockResolvedValue({ success: true, messageId: "msg-1" }),
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    onMessage: vi.fn(),
  };
  return {
    adapterRegistry: {
      get: vi.fn().mockReturnValue(mockAdapter),
      register: vi.fn(),
      platforms: vi.fn().mockReturnValue(["telegram"]),
      connectAll: vi.fn().mockResolvedValue(undefined),
      disconnectAll: vi.fn().mockResolvedValue(undefined),
    },
  };
});

// ── 导入模块 ──

import type { AdapterRegistry as AdapterRegistryType } from "./adapter-registry.js";
// AdapterRegistry 不使用 mock 版本，直接使用原始类
const { AdapterRegistry } = await vi.importActual<typeof import("./adapter-registry.js")>("./adapter-registry.js");
import { RateLimiter } from "./rate-limiter.js";
import { BruteForceGuard } from "./brute-force-guard.js";
import { generateBindingCode, isValidBindingCode } from "./binding-code.js";
import { parseTelegramUpdate, TelegramAdapter, type TelegramUpdate } from "./telegram-adapter.js";
import { handleInboundMessage, type MessageHandlerDeps } from "./message-handler.js";
import type { IMAdapter, InboundMessage } from "./types.js";
import * as imBindingRepo from "../db/repositories/im-binding.js";
import * as imBindingCodeRepo from "../db/repositories/im-binding-code.js";

// ── 路由测试辅助 ──

import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { Router } from "../router.js";
import { registerIMRoutes } from "../routes/im.js";

function createMockReq(method: string, url: string, body?: any, headers?: Record<string, string>): IncomingMessage {
  const socket = new Socket();
  const req = new IncomingMessage(socket);
  req.method = method;
  req.url = url;
  req.headers = { host: "localhost", ...headers };
  if (body) {
    const json = JSON.stringify(body);
    process.nextTick(() => {
      req.push(json);
      req.push(null);
    });
  } else {
    process.nextTick(() => req.push(null));
  }
  return req;
}

function createMockRes(): ServerResponse & { _status: number; _body: any } {
  const socket = new Socket();
  const res = new ServerResponse(new IncomingMessage(socket)) as any;
  res._status = 200;
  res._body = null;
  res.writeHead = vi.fn((status: number) => {
    res._status = status;
    return res;
  });
  res.end = vi.fn((data?: string) => {
    if (data) res._body = JSON.parse(data);
  });
  return res;
}

// ═══════════════════════════════════════════════════
// 1. AdapterRegistry
// ═══════════════════════════════════════════════════

describe("AdapterRegistry", () => {
  let registry: AdapterRegistryType;

  const mockAdapter: IMAdapter = {
    platform: "telegram",
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    onMessage: vi.fn(),
    send: vi.fn().mockResolvedValue({ success: true }),
  };

  beforeEach(() => {
    registry = new AdapterRegistry();
  });

  it("should_register_adapter_when_platform_not_yet_registered", () => {
    registry.register(mockAdapter);
    expect(registry.get("telegram")).toBe(mockAdapter);
  });

  it("should_throw_when_registering_duplicate_platform", () => {
    registry.register(mockAdapter);
    expect(() => registry.register(mockAdapter)).toThrow("already registered");
  });

  it("should_return_undefined_when_platform_not_registered", () => {
    expect(registry.get("feishu")).toBeUndefined();
  });

  it("should_list_all_registered_platforms", () => {
    registry.register(mockAdapter);
    const feishuAdapter = { ...mockAdapter, platform: "feishu" as const };
    registry.register(feishuAdapter);
    expect(registry.platforms()).toEqual(["telegram", "feishu"]);
  });

  it("should_connect_all_adapters", async () => {
    registry.register(mockAdapter);
    await registry.connectAll();
    expect(mockAdapter.connect).toHaveBeenCalled();
  });

  it("should_disconnect_all_adapters", async () => {
    registry.register(mockAdapter);
    await registry.disconnectAll();
    expect(mockAdapter.disconnect).toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════
// 2. RateLimiter
// ═══════════════════════════════════════════════════

describe("RateLimiter", () => {
  it("should_allow_request_when_under_limit", () => {
    const limiter = new RateLimiter(3, 60_000);
    expect(limiter.check("user-1")).toBe(true);
    expect(limiter.check("user-1")).toBe(true);
    expect(limiter.check("user-1")).toBe(true);
  });

  it("should_reject_request_when_limit_reached", () => {
    const limiter = new RateLimiter(2, 60_000);
    expect(limiter.check("user-1")).toBe(true);
    expect(limiter.check("user-1")).toBe(true);
    expect(limiter.check("user-1")).toBe(false); // 第 3 次
  });

  it("should_track_keys_independently", () => {
    const limiter = new RateLimiter(1, 60_000);
    expect(limiter.check("user-1")).toBe(true);
    expect(limiter.check("user-2")).toBe(true); // 不同 key
    expect(limiter.check("user-1")).toBe(false);
  });

  it("should_reset_after_window_expires", () => {
    const limiter = new RateLimiter(1, 100); // 100ms 窗口
    expect(limiter.check("user-1")).toBe(true);
    expect(limiter.check("user-1")).toBe(false);

    // 模拟时间流逝：直接清空（简化测试）
    limiter.reset("user-1");
    expect(limiter.check("user-1")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════
// 3. BruteForceGuard
// ═══════════════════════════════════════════════════

describe("BruteForceGuard", () => {
  let guard: BruteForceGuard;

  beforeEach(() => {
    guard = new BruteForceGuard(3, 5 * 60_000, 30 * 60_000);
  });

  it("should_allow_first_attempt", () => {
    expect(guard.check("key-1")).toEqual({ allowed: true });
  });

  it("should_allow_attempts_under_limit", () => {
    guard.recordAttempt("key-1");
    guard.recordAttempt("key-1");
    expect(guard.check("key-1")).toEqual({ allowed: true });
  });

  it("should_lock_when_max_attempts_reached", () => {
    guard.recordAttempt("key-1");
    guard.recordAttempt("key-1");
    guard.recordAttempt("key-1"); // 第 3 次触发锁定
    const result = guard.check("key-1");
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.retryAfterMs).toBeGreaterThan(0);
    }
  });

  it("should_reset_on_success", () => {
    guard.recordAttempt("key-1");
    guard.recordAttempt("key-1");
    guard.reset("key-1");
    expect(guard.check("key-1")).toEqual({ allowed: true });
  });
});

// ═══════════════════════════════════════════════════
// 4. Binding Code
// ═══════════════════════════════════════════════════

describe("Binding Code", () => {
  it("should_generate_8_char_code", () => {
    const code = generateBindingCode();
    expect(code).toHaveLength(8);
  });

  it("should_generate_alphanumeric_uppercase_code", () => {
    const code = generateBindingCode();
    expect(code).toMatch(/^[A-Z0-9]{8}$/);
  });

  it("should_generate_unique_codes", () => {
    const codes = new Set(Array.from({ length: 100 }, () => generateBindingCode()));
    // 100 个码应该全部不同（碰撞概率极低）
    expect(codes.size).toBe(100);
  });

  it("should_validate_correct_format", () => {
    expect(isValidBindingCode("ABCD1234")).toBe(true);
    expect(isValidBindingCode("ZZZZ9999")).toBe(true);
  });

  it("should_reject_invalid_format", () => {
    expect(isValidBindingCode("abcd1234")).toBe(false);  // 小写
    expect(isValidBindingCode("ABCD123")).toBe(false);   // 7 位
    expect(isValidBindingCode("ABCD12345")).toBe(false); // 9 位
    expect(isValidBindingCode("ABCD-123")).toBe(false);  // 含特殊字符
    expect(isValidBindingCode("")).toBe(false);           // 空
  });
});

// ═══════════════════════════════════════════════════
// 5. Telegram Update Parser
// ═══════════════════════════════════════════════════

describe("parseTelegramUpdate", () => {
  it("should_parse_text_message_when_valid_dm", () => {
    const update: TelegramUpdate = {
      update_id: 1,
      message: {
        message_id: 100,
        from: { id: 42, first_name: "Test" },
        chat: { id: 42, type: "private" },
        text: "hello world",
      },
    };
    const msg = parseTelegramUpdate(update);
    expect(msg).not.toBeNull();
    expect(msg!.platform).toBe("telegram");
    expect(msg!.platformUid).toBe("42");
    expect(msg!.chatId).toBe("42");
    expect(msg!.chatType).toBe("dm");
    expect(msg!.text).toBe("hello world");
    expect(msg!.messageType).toBe("text");
  });

  it("should_parse_voice_message", () => {
    const update: TelegramUpdate = {
      update_id: 2,
      message: {
        message_id: 101,
        from: { id: 42, first_name: "Test" },
        chat: { id: 42, type: "private" },
        voice: { file_id: "voice-file-123", duration: 10 },
      },
    };
    const msg = parseTelegramUpdate(update);
    expect(msg!.messageType).toBe("voice");
    expect(msg!.mediaUrls).toEqual(["voice-file-123"]);
  });

  it("should_parse_photo_message_with_caption", () => {
    const update: TelegramUpdate = {
      update_id: 3,
      message: {
        message_id: 102,
        from: { id: 42, first_name: "Test" },
        chat: { id: 42, type: "private" },
        caption: "会议白板",
        photo: [
          { file_id: "photo-small", width: 100, height: 100 },
          { file_id: "photo-large", width: 800, height: 600 },
        ],
      },
    };
    const msg = parseTelegramUpdate(update);
    expect(msg!.messageType).toBe("image");
    expect(msg!.text).toBe("会议白板");
    expect(msg!.mediaUrls).toEqual(["photo-large"]); // 取最大分辨率
  });

  it("should_parse_group_message", () => {
    const update: TelegramUpdate = {
      update_id: 4,
      message: {
        message_id: 103,
        from: { id: 42, first_name: "Test" },
        chat: { id: -100123, type: "group" },
        text: "@V2NoteBot 记录这个",
      },
    };
    const msg = parseTelegramUpdate(update);
    expect(msg!.chatType).toBe("group");
  });

  it("should_return_null_when_no_message", () => {
    const update: TelegramUpdate = { update_id: 5 };
    expect(parseTelegramUpdate(update)).toBeNull();
  });

  it("should_return_null_when_bot_message", () => {
    const update: TelegramUpdate = {
      update_id: 6,
      message: {
        message_id: 104,
        from: { id: 99, is_bot: true, first_name: "Bot" },
        chat: { id: 42, type: "private" },
        text: "hello",
      },
    };
    expect(parseTelegramUpdate(update)).toBeNull();
  });

  it("should_return_null_when_channel_message", () => {
    const update: TelegramUpdate = {
      update_id: 7,
      message: {
        message_id: 105,
        from: { id: 42, first_name: "Test" },
        chat: { id: -100999, type: "channel" },
        text: "channel post",
      },
    };
    expect(parseTelegramUpdate(update)).toBeNull();
  });

  it("should_parse_sticker_as_sticker_type", () => {
    const update: TelegramUpdate = {
      update_id: 8,
      message: {
        message_id: 106,
        from: { id: 42, first_name: "Test" },
        chat: { id: 42, type: "private" },
        sticker: { file_id: "sticker-123" },
      },
    };
    const msg = parseTelegramUpdate(update);
    expect(msg!.messageType).toBe("sticker");
  });

  it("should_include_reply_to_text_when_present", () => {
    const update: TelegramUpdate = {
      update_id: 9,
      message: {
        message_id: 107,
        from: { id: 42, first_name: "Test" },
        chat: { id: 42, type: "private" },
        text: "对的",
        reply_to_message: {
          message_id: 100,
          chat: { id: 42, type: "private" },
          text: "原始消息内容",
        },
      },
    };
    const msg = parseTelegramUpdate(update);
    expect(msg!.replyToText).toBe("原始消息内容");
  });
});

// ═══════════════════════════════════════════════════
// 6. IMMessageHandler — 核心消息处理
// ═══════════════════════════════════════════════════

describe("handleInboundMessage", () => {
  let deps: MessageHandlerDeps;

  beforeEach(() => {
    vi.clearAllMocks();
    deps = {
      rateLimiter: new RateLimiter(30, 60_000),
      bruteForceGuard: new BruteForceGuard(5, 5 * 60_000, 30 * 60_000),
      createRecord: vi.fn().mockResolvedValue({ id: "rec-1" }),
      processEntry: vi.fn().mockResolvedValue({}),
    };
  });

  function makeTextMsg(overrides?: Partial<InboundMessage>): InboundMessage {
    return {
      platform: "telegram",
      platformUid: "tg-42",
      chatId: "chat-42",
      chatType: "dm",
      text: "测试消息",
      messageType: "text",
      raw: {},
      ...overrides,
    };
  }

  // 场景 1.5: 未绑定用户首次使用
  it("should_reply_binding_guide_when_user_not_bound", async () => {
    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue(null);
    const result = await handleInboundMessage(makeTextMsg({ text: "随便说点什么" }), deps);
    expect(result.action).toBe("binding_guide");
    expect(result.replyText).toContain("绑定");
  });

  // 场景 1.2: IM 侧完成绑定
  it("should_bind_successfully_when_valid_code", async () => {
    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue(null);
    vi.mocked(imBindingCodeRepo.findValidCode).mockResolvedValue({
      id: "code-1", user_id: "user-1", platform: "telegram",
      code: "ABCD1234", expires_at: "2026-04-29T00:05:00.000Z",
      used: false, created_at: "2026-04-29T00:00:00.000Z",
    });

    const result = await handleInboundMessage(makeTextMsg({ text: "ABCD1234" }), deps);
    expect(result.action).toBe("binding_success");
    expect(result.replyText).toContain("绑定成功");
    expect(imBindingCodeRepo.markUsed).toHaveBeenCalledWith("code-1");
    expect(imBindingRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      user_id: "user-1",
      platform: "telegram",
      platform_uid: "tg-42",
    }));
  });

  // 场景 1.3: 绑定码过期
  it("should_reply_expired_when_code_not_found", async () => {
    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue(null);
    vi.mocked(imBindingCodeRepo.findValidCode).mockResolvedValue(null);

    const result = await handleInboundMessage(makeTextMsg({ text: "XXXX0000" }), deps);
    expect(result.action).toBe("binding_expired");
    expect(result.replyText).toContain("过期");
  });

  // 场景 1.6: 重复绑定防护
  it("should_reject_when_platform_uid_already_bound_to_other_user", async () => {
    // 首次 findByPlatformUid 返回 null（message-handler 第一次查），
    // 但绑定码对应的 user 不是当前 platformUid 所绑定的用户
    vi.mocked(imBindingRepo.findByPlatformUid)
      .mockResolvedValueOnce(null) // 第一次：未绑定
      .mockResolvedValueOnce({     // 第二次（handleUnboundMessage 内部再次检查）
        id: "bind-other", user_id: "user-other", platform: "telegram",
        platform_uid: "tg-42", platform_chat_id: "chat-42", bound_at: "2026-04-28T00:00:00.000Z",
      });
    vi.mocked(imBindingCodeRepo.findValidCode).mockResolvedValue({
      id: "code-2", user_id: "user-b", platform: "telegram",
      code: "YYYY9999", expires_at: "2026-04-29T00:05:00.000Z",
      used: false, created_at: "2026-04-29T00:00:00.000Z",
    });

    const result = await handleInboundMessage(makeTextMsg({ text: "YYYY9999" }), deps);
    expect(result.action).toBe("binding_already_bound");
    expect(result.replyText).toContain("已绑定到其他");
  });

  // 场景 2.1: 文字消息 → Record
  it("should_capture_text_message_when_user_bound", async () => {
    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue({
      id: "bind-1", user_id: "user-1", platform: "telegram",
      platform_uid: "tg-42", platform_chat_id: "chat-42", bound_at: "2026-04-29T00:00:00.000Z",
    });

    const result = await handleInboundMessage(makeTextMsg(), deps);
    expect(result.action).toBe("message_captured");
    expect(result.replyText).toBe("✓ 已记录");
    expect(result.userId).toBe("user-1");
    expect(result.recordCreated).toBe(true);
    expect(deps.createRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: "user-1",
      sourceContext: "im",
    }));
  });

  // 场景 2.2: 语音消息 → Record
  it("should_capture_voice_message_when_user_bound", async () => {
    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue({
      id: "bind-1", user_id: "user-1", platform: "telegram",
      platform_uid: "tg-42", platform_chat_id: "chat-42", bound_at: "2026-04-29T00:00:00.000Z",
    });

    const result = await handleInboundMessage(
      makeTextMsg({ messageType: "voice", mediaUrls: ["voice-file-id"] }),
      deps,
    );
    expect(result.action).toBe("message_captured");
    expect(result.replyText).toContain("语音已收到");
  });

  // 场景 2.3: 图片消息 → Record
  it("should_capture_image_message_when_user_bound", async () => {
    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue({
      id: "bind-1", user_id: "user-1", platform: "telegram",
      platform_uid: "tg-42", platform_chat_id: "chat-42", bound_at: "2026-04-29T00:00:00.000Z",
    });

    const result = await handleInboundMessage(
      makeTextMsg({ text: "今天的会议白板", messageType: "image", mediaUrls: ["photo-large"] }),
      deps,
    );
    expect(result.action).toBe("message_captured");
    expect(result.replyText).toContain("图片已记录");
  });

  // 边界条件：不支持的消息类型
  it("should_reject_unsupported_message_type_when_sticker", async () => {
    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue({
      id: "bind-1", user_id: "user-1", platform: "telegram",
      platform_uid: "tg-42", platform_chat_id: "chat-42", bound_at: "2026-04-29T00:00:00.000Z",
    });

    const result = await handleInboundMessage(
      makeTextMsg({ messageType: "sticker" }),
      deps,
    );
    expect(result.action).toBe("unsupported_type");
    expect(result.replyText).toContain("暂不支持此类型消息");
  });

  // 边界条件：超长消息截断
  it("should_truncate_text_when_exceeds_5000_chars", async () => {
    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue({
      id: "bind-1", user_id: "user-1", platform: "telegram",
      platform_uid: "tg-42", platform_chat_id: "chat-42", bound_at: "2026-04-29T00:00:00.000Z",
    });

    const longText = "A".repeat(6000);
    const result = await handleInboundMessage(makeTextMsg({ text: longText }), deps);
    expect(result.action).toBe("text_truncated");
    expect(result.replyText).toContain("仅记录前 5000 字");
    // 确认 createRecord 收到的文本已截断
    expect(deps.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringMatching(/^A{5000}$/),
      }),
    );
  });

  // 边界条件：消息限流
  it("should_rate_limit_when_flooding", async () => {
    const limiter = new RateLimiter(2, 60_000);
    const localDeps = { ...deps, rateLimiter: limiter };

    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue({
      id: "bind-1", user_id: "user-1", platform: "telegram",
      platform_uid: "tg-42", platform_chat_id: "chat-42", bound_at: "2026-04-29T00:00:00.000Z",
    });

    await handleInboundMessage(makeTextMsg(), localDeps);
    await handleInboundMessage(makeTextMsg(), localDeps);
    const result = await handleInboundMessage(makeTextMsg(), localDeps);
    expect(result.action).toBe("rate_limited");
  });

  // 边界条件：暴力破解锁定
  it("should_lock_out_when_brute_force_detected", async () => {
    const guard = new BruteForceGuard(2, 5 * 60_000, 30 * 60_000);
    const localDeps = { ...deps, bruteForceGuard: guard };

    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue(null);
    vi.mocked(imBindingCodeRepo.findValidCode).mockResolvedValue(null);

    // 2 次失败尝试后锁定
    await handleInboundMessage(makeTextMsg({ text: "XXXX0001" }), localDeps);
    await handleInboundMessage(makeTextMsg({ text: "XXXX0002" }), localDeps);
    const result = await handleInboundMessage(makeTextMsg({ text: "XXXX0003" }), localDeps);
    expect(result.action).toBe("brute_force_locked");
    expect(result.replyText).toContain("分钟后再试");
  });

  // 边界条件：引用消息放入 metadata
  it("should_include_reply_to_text_in_metadata_when_present", async () => {
    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue({
      id: "bind-1", user_id: "user-1", platform: "telegram",
      platform_uid: "tg-42", platform_chat_id: "chat-42", bound_at: "2026-04-29T00:00:00.000Z",
    });

    await handleInboundMessage(
      makeTextMsg({ text: "对的", replyToText: "原始消息" }),
      deps,
    );
    expect(deps.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          reply_to_text: "原始消息",
        }),
      }),
    );
  });

  // 边界条件：未绑定用户发送非文字消息
  it("should_reply_binding_guide_when_unbound_user_sends_voice", async () => {
    vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue(null);
    const result = await handleInboundMessage(
      makeTextMsg({ messageType: "voice", text: "" }),
      deps,
    );
    expect(result.action).toBe("binding_guide");
  });
});

// ═══════════════════════════════════════════════════
// 7. IM 路由
// ═══════════════════════════════════════════════════

describe("IM Routes", () => {
  let router: Router;

  beforeEach(() => {
    vi.clearAllMocks();
    router = new Router();
    registerIMRoutes(router);
  });

  const authHeaders = { authorization: "Bearer mock-token" };

  // 场景 1.1: 生成绑定码
  describe("POST /api/v1/im/binding/code", () => {
    it("should_return_code_when_valid_platform", async () => {
      vi.mocked(imBindingRepo.findByUserAndPlatform).mockResolvedValue(null);

      const req = createMockReq("POST", "/api/v1/im/binding/code",
        { platform: "telegram" }, authHeaders);
      const res = createMockRes();
      await router.handle(req, res);

      expect(res._status).toBe(200);
      expect(res._body.code).toMatch(/^[A-Z0-9]{8}$/);
      expect(res._body.expiresAt).toBeDefined();
    });

    it("should_reject_when_invalid_platform", async () => {
      const req = createMockReq("POST", "/api/v1/im/binding/code",
        { platform: "whatsapp" }, authHeaders);
      const res = createMockRes();
      await router.handle(req, res);

      expect(res._status).toBe(400);
    });

    it("should_reject_when_already_bound", async () => {
      vi.mocked(imBindingRepo.findByUserAndPlatform).mockResolvedValue({
        id: "bind-1", user_id: "user-1", platform: "telegram",
        platform_uid: "tg-42", platform_chat_id: "chat-42", bound_at: "2026-04-29T00:00:00.000Z",
      });

      const req = createMockReq("POST", "/api/v1/im/binding/code",
        { platform: "telegram" }, authHeaders);
      const res = createMockRes();
      await router.handle(req, res);

      expect(res._status).toBe(409);
    });

    it("should_invalidate_old_codes_when_generating_new", async () => {
      vi.mocked(imBindingRepo.findByUserAndPlatform).mockResolvedValue(null);

      const req = createMockReq("POST", "/api/v1/im/binding/code",
        { platform: "telegram" }, authHeaders);
      const res = createMockRes();
      await router.handle(req, res);

      expect(imBindingCodeRepo.invalidateUserCodes).toHaveBeenCalledWith("user-1", "telegram");
    });
  });

  // GET /api/v1/im/bindings
  describe("GET /api/v1/im/bindings", () => {
    it("should_return_user_bindings", async () => {
      vi.mocked(imBindingRepo.findByUser).mockResolvedValue([
        {
          id: "bind-1", user_id: "user-1", platform: "telegram",
          platform_uid: "tg-42", platform_chat_id: "chat-42", bound_at: "2026-04-29T00:00:00.000Z",
        },
      ]);

      const req = createMockReq("GET", "/api/v1/im/bindings", undefined, authHeaders);
      const res = createMockRes();
      await router.handle(req, res);

      expect(res._status).toBe(200);
      expect(res._body.bindings).toHaveLength(1);
      expect(res._body.bindings[0].platform).toBe("telegram");
    });

    it("should_return_empty_array_when_no_bindings", async () => {
      vi.mocked(imBindingRepo.findByUser).mockResolvedValue([]);

      const req = createMockReq("GET", "/api/v1/im/bindings", undefined, authHeaders);
      const res = createMockRes();
      await router.handle(req, res);

      expect(res._body.bindings).toEqual([]);
    });
  });

  // 场景 1.4: 解除绑定
  describe("DELETE /api/v1/im/bindings/:platform", () => {
    it("should_unbind_when_binding_exists", async () => {
      vi.mocked(imBindingRepo.deleteByUserAndPlatform).mockResolvedValue({
        id: "bind-1", user_id: "user-1", platform: "telegram",
        platform_uid: "tg-42", platform_chat_id: "chat-42", bound_at: "2026-04-29T00:00:00.000Z",
      });

      const req = createMockReq("DELETE", "/api/v1/im/bindings/telegram", undefined, authHeaders);
      const res = createMockRes();
      await router.handle(req, res);

      expect(res._status).toBe(200);
      expect(res._body.ok).toBe(true);
    });

    it("should_return_404_when_no_binding", async () => {
      vi.mocked(imBindingRepo.deleteByUserAndPlatform).mockResolvedValue(null);

      const req = createMockReq("DELETE", "/api/v1/im/bindings/telegram", undefined, authHeaders);
      const res = createMockRes();
      await router.handle(req, res);

      expect(res._status).toBe(404);
    });

    it("should_reject_invalid_platform", async () => {
      const req = createMockReq("DELETE", "/api/v1/im/bindings/whatsapp", undefined, authHeaders);
      const res = createMockRes();
      await router.handle(req, res);

      expect(res._status).toBe(400);
    });
  });

  // Telegram Webhook
  describe("POST /api/v1/im/webhook/telegram", () => {
    it("should_return_ok_when_valid_update", async () => {
      // 未绑定用户 → 返回引导
      vi.mocked(imBindingRepo.findByPlatformUid).mockResolvedValue(null);

      const req = createMockReq("POST", "/api/v1/im/webhook/telegram", {
        update_id: 1,
        message: {
          message_id: 100,
          from: { id: 42, first_name: "Test" },
          chat: { id: 42, type: "private" },
          text: "hello",
        },
      });
      const res = createMockRes();
      await router.handle(req, res);

      expect(res._status).toBe(200);
      expect(res._body.ok).toBe(true);
    });

    it("should_return_ok_when_no_message_in_update", async () => {
      const req = createMockReq("POST", "/api/v1/im/webhook/telegram", {
        update_id: 99,
      });
      const res = createMockRes();
      await router.handle(req, res);

      expect(res._status).toBe(200);
    });

    it("should_reject_when_no_update_id", async () => {
      const req = createMockReq("POST", "/api/v1/im/webhook/telegram", {});
      const res = createMockRes();
      await router.handle(req, res);

      expect(res._status).toBe(400);
    });
  });
});

// ═══════════════════════════════════════════════════
// 8. SourceContext 扩展
// ═══════════════════════════════════════════════════

describe("SourceContext extension", () => {
  it("should_accept_im_as_valid_source_context", () => {
    // 类型级验证：如果 "im" 不在 SourceContext 联合类型中，tsc 编译会报错
    // 这里做运行时 sanity check
    const imContext: import("../handlers/process.js").SourceContext = "im";
    expect(imContext).toBe("im");
  });
});
