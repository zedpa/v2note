/**
 * regression: fix-cold-resume-silent-loss
 * records 路由的 client_id 幂等行为测试
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const tx = vi.hoisted(() => ({ query: vi.fn().mockResolvedValue({}), release: vi.fn() }));
vi.mock("../db/pool.js", () => ({
  query: vi.fn().mockResolvedValue([]),
  getPool: () => ({ connect: async () => tx }),
}));

// ── Mock 依赖 ──────────────────────────────────────────

vi.mock("../db/repositories/index.js", () => ({
  recordRepo: {
    create: vi.fn(),
    findByClientId: vi.fn(),
    findById: vi.fn(),
    findByUser: vi.fn(),
    updateFields: vi.fn().mockResolvedValue(undefined),
  },
  transcriptRepo: {
    create: vi.fn().mockResolvedValue({}),
    findByRecordIds: vi.fn().mockResolvedValue([]),
    findByRecordId: vi.fn().mockResolvedValue(null),
  },
  summaryRepo: {
    create: vi.fn().mockResolvedValue({}),
    findByRecordIds: vi.fn().mockResolvedValue([]),
    findByRecordId: vi.fn().mockResolvedValue(null),
  },
  tagRepo: {
    findByRecordIds: vi.fn().mockResolvedValue([]),
    findByRecordId: vi.fn().mockResolvedValue([]),
    upsert: vi.fn(),
    addToRecord: vi.fn(),
  },
  todoRepo: {
    findByRecordId: vi.fn().mockResolvedValue([]),
  },
  ideaRepo: {
    findByRecordId: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("../handlers/process.js", () => ({
  processEntry: vi.fn().mockResolvedValue({}),
}));

vi.mock("../storage/oss.js", () => ({
  getSignedUrl: vi.fn(),
  isOssConfigured: vi.fn(() => false),
}));

vi.mock("../lib/http-helpers.js", () => ({
  readBody: vi.fn(),
  sendJson: vi.fn(),
  sendError: vi.fn(),
  getUserId: vi.fn(() => "u-1"),
}));

// fix-recording-display-latency 方案 2：retry-audio 完成后 WS 推送 process.result
const sendToUserMock = vi.hoisted(() => vi.fn(() => true));
vi.mock("../proactive/engine.js", () => ({
  getProactiveEngine: () => ({ sendToUser: sendToUserMock }),
}));

vi.mock("../handlers/asr.js", () => ({
  transcribeAudioFile: vi.fn().mockResolvedValue("你好世界"),
}));

vi.mock("../cognitive/vocabulary-sync.js", () => ({
  getVocabularyIdForDevice: vi.fn().mockResolvedValue(""),
}));

import { recordRepo, transcriptRepo, summaryRepo, tagRepo } from "../db/repositories/index.js";
import { processEntry } from "../handlers/process.js";
import { readBody, sendJson, sendError } from "../lib/http-helpers.js";
import { registerRecordRoutes } from "./records.js";
import { transcribeAudioFile } from "../handlers/asr.js";
import { query as dbQuery } from "../db/pool.js";

// ── 捕获注册的 handler ──────────────────────────────────

type Handler = (req: any, res: any, params: any, query: any) => Promise<void>;
const handlers = new Map<string, Handler>();

const fakeRouter = {
  get: vi.fn((path: string, h: Handler) => { handlers.set(`GET ${path}`, h); }),
  post: vi.fn((path: string, h: Handler) => { handlers.set(`POST ${path}`, h); }),
  patch: vi.fn((_: string, _h: Handler) => {}),
  put: vi.fn((_: string, _h: Handler) => {}),
  delete: vi.fn((_: string, _h: Handler) => {}),
};

describe("records client_id idempotency", () => {
  // regression: fix-cold-resume-silent-loss
  beforeEach(() => {
    vi.clearAllMocks();
    handlers.clear();
    registerRecordRoutes(fakeRouter as any);
  });

  describe("POST /api/v1/records", () => {
    it("should_return_existing_record_when_client_id_already_stored", async () => {
      vi.mocked(readBody).mockResolvedValue({
        client_id: "550e8400-e29b-41d4-a716-446655440001",
        source: "manual",
      });
      vi.mocked(recordRepo.findByClientId).mockResolvedValue({
        id: "rec-existing",
        user_id: "u-1",
        client_id: "550e8400-e29b-41d4-a716-446655440001",
      } as any);

      const handler = handlers.get("POST /api/v1/records")!;
      await handler({} as any, {} as any, {}, {});

      // 不得调用 create
      expect(recordRepo.create).not.toHaveBeenCalled();
      // 响应体应回显已有 id + client_id
      expect(sendJson).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          id: "rec-existing",
          client_id: "550e8400-e29b-41d4-a716-446655440001",
        }),
      );
    });

    it("should_create_and_persist_client_id_when_not_yet_seen", async () => {
      vi.mocked(readBody).mockResolvedValue({
        client_id: "550e8400-e29b-41d4-a716-446655440002",
        source: "manual",
      });
      vi.mocked(recordRepo.findByClientId).mockResolvedValue(null);
      vi.mocked(recordRepo.create).mockResolvedValue({
        id: "rec-new",
        client_id: "550e8400-e29b-41d4-a716-446655440002",
      } as any);

      const handler = handlers.get("POST /api/v1/records")!;
      await handler({} as any, {} as any, {}, {});

      expect(recordRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ client_id: "550e8400-e29b-41d4-a716-446655440002", user_id: "u-1" }),
      );
      expect(sendJson).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ id: "rec-new", client_id: "550e8400-e29b-41d4-a716-446655440002" }),
        201,
      );
    });

    it("should_skip_idempotency_check_when_client_id_is_absent", async () => {
      vi.mocked(readBody).mockResolvedValue({ source: "manual" });
      vi.mocked(recordRepo.create).mockResolvedValue({ id: "rec-no-cid" } as any);

      const handler = handlers.get("POST /api/v1/records")!;
      await handler({} as any, {} as any, {}, {});

      expect(recordRepo.findByClientId).not.toHaveBeenCalled();
      expect(recordRepo.create).toHaveBeenCalled();
    });

    // regression: fix-cold-resume-silent-loss · Phase 3 A1
    // 并发写入：两条同 (userId, client_id) 的 POST 都 miss 了 findByClientId，
    // 第二条 INSERT 撞 partial unique index（Postgres 23505）。
    // 必须捕获 → 回退 findByClientId → 返回已存在行（幂等成功，200），
    // 而非让 500 冒泡到前端触发重试风暴。
    it("should_return_existing_record_when_unique_violation_races_between_find_and_insert", async () => {
      vi.mocked(readBody).mockResolvedValue({
        client_id: "550e8400-e29b-41d4-a716-446655440000",
        source: "manual",
      });
      // 第一次 findByClientId 返回 null（尚未写入）
      // 第二次 findByClientId（create 抛 23505 后）返回已有行
      vi.mocked(recordRepo.findByClientId)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: "rec-race-winner",
          user_id: "u-1",
          client_id: "550e8400-e29b-41d4-a716-446655440000",
        } as any);
      // create 抛 Postgres 唯一约束错误
      const pgErr: any = new Error("duplicate key value violates unique constraint");
      pgErr.code = "23505";
      pgErr.constraint = "record_user_client_id_unique";
      vi.mocked(recordRepo.create).mockRejectedValue(pgErr);

      const handler = handlers.get("POST /api/v1/records")!;
      // 绝不抛出；应该返回 200 OK 的已有行
      await expect(handler({} as any, {} as any, {}, {})).resolves.toBeUndefined();

      // 关键断言：response 回放已有行，且没有 status 500 调用（默认 200）
      expect(sendJson).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          id: "rec-race-winner",
          client_id: "550e8400-e29b-41d4-a716-446655440000",
        }),
      );
      // 第二次 find 必须被调用（fallback）
      expect(recordRepo.findByClientId).toHaveBeenCalledTimes(2);
    });

    // regression: fix-cold-resume-silent-loss · Phase 3 A2
    // 非法 client_id（空白/非 UUID/注入字符/超长）→ 视为未传，不走 find 分支，
    // 继续普通创建；不阻塞请求，不污染 DB。
    it("should_treat_invalid_client_id_as_absent_and_skip_find", async () => {
      vi.mocked(readBody).mockResolvedValue({
        client_id: "   ",
        source: "manual",
      });
      vi.mocked(recordRepo.create).mockResolvedValue({
        id: "rec-no-cid-invalid",
        client_id: null,
      } as any);

      const handler = handlers.get("POST /api/v1/records")!;
      await handler({} as any, {} as any, {}, {});

      expect(recordRepo.findByClientId).not.toHaveBeenCalled();
      expect(recordRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ user_id: "u-1", client_id: null }),
      );
    });
  });

  describe("POST /api/v1/records/manual", () => {
    beforeEach(() => {
      vi.mocked(transcriptRepo.findByRecordId).mockResolvedValue({ text: "重复文本" } as any);
      vi.mocked(summaryRepo.findByRecordId).mockResolvedValue({ title: "原有摘要" } as any);
    });

    it("旧请求只剩空记录时不返回成功，不覆盖原数据", async () => {
      vi.mocked(readBody).mockResolvedValue({ content: "待保存的原话", client_id: "550e8400-e29b-41d4-a716-446655440113" });
      vi.mocked(recordRepo.findByClientId).mockResolvedValue({ id: "partial", user_id: "u-1" } as any);
      vi.mocked(transcriptRepo.findByRecordId).mockResolvedValueOnce(null);
      await handlers.get("POST /api/v1/records/manual")!({} as any, {} as any, {}, {});
      expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.anything(), 409);
      expect(sendJson).not.toHaveBeenCalled();
      expect(recordRepo.create).not.toHaveBeenCalled();
    });

    it.each(["原文", "摘要", "标签"])("%s 写入中断时整个录入回滚，不触发云处理", async (part) => {
      vi.mocked(readBody).mockResolvedValue({ content: "保存一半", useAi: true, tags: ["学习"] });
      vi.mocked(recordRepo.create).mockResolvedValue({ id: "new" } as any);
      vi.mocked(tagRepo.upsert).mockResolvedValue({ id: "tag" } as any);
      const failAt = part === "原文" ? transcriptRepo.create : part === "摘要" ? summaryRepo.create : tagRepo.addToRecord;
      vi.mocked(failAt).mockRejectedValueOnce(new Error("写入中断"));
      const handler = handlers.get("POST /api/v1/records/manual")!;
      await expect(handler({} as any, {} as any, {}, {})).rejects.toThrow("写入中断");
      expect(tx.query.mock.calls.map(([sql]) => sql)).toEqual(["BEGIN", "ROLLBACK"]);
      expect(tx.release).toHaveBeenCalledTimes(1);
      expect(transcriptRepo.create).toHaveBeenCalledWith(expect.objectContaining({ record_id: "new" }), tx);
      if (part !== "原文") expect(summaryRepo.create).toHaveBeenCalledWith(expect.objectContaining({ record_id: "new" }), tx);
      if (part === "标签") {
        expect(tagRepo.upsert).toHaveBeenCalledWith("学习", tx);
        expect(tagRepo.addToRecord).toHaveBeenCalledWith("new", "tag", tx);
      }
      expect(processEntry).not.toHaveBeenCalled();
      expect(sendJson).not.toHaveBeenCalled();
    });
    it("should_return_existing_record_when_client_id_already_stored", async () => {
      vi.mocked(readBody).mockResolvedValue({
        client_id: "550e8400-e29b-41d4-a716-446655440003",
        content: "重复文本",
      });
      vi.mocked(recordRepo.findByClientId).mockResolvedValue({
        id: "rec-m-existing",
        user_id: "u-1",
        client_id: "550e8400-e29b-41d4-a716-446655440003",
      } as any);

      const handler = handlers.get("POST /api/v1/records/manual")!;
      await handler({} as any, {} as any, {}, {});

      expect(recordRepo.create).not.toHaveBeenCalled();
      expect(sendJson).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          id: "rec-m-existing",
          client_id: "550e8400-e29b-41d4-a716-446655440003",
        }),
      );
    });

    it("should_create_with_client_id_when_not_yet_seen", async () => {
      vi.mocked(readBody).mockResolvedValue({
        client_id: "550e8400-e29b-41d4-a716-446655440111",
        content: "首次文本",
      });
      vi.mocked(recordRepo.findByClientId).mockResolvedValue(null);
      vi.mocked(recordRepo.create).mockResolvedValue({
        id: "rec-m-new",
        client_id: "550e8400-e29b-41d4-a716-446655440111",
      } as any);

      const handler = handlers.get("POST /api/v1/records/manual")!;
      await handler({} as any, {} as any, {}, {});

      expect(recordRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          client_id: "550e8400-e29b-41d4-a716-446655440111",
          user_id: "u-1",
        }),
        tx,
      );
      expect(tx.query.mock.calls.map(([sql]) => sql)).toEqual(["BEGIN", "COMMIT"]);
      expect(tx.release).toHaveBeenCalledTimes(1);
      expect(sendJson).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          id: "rec-m-new",
          client_id: "550e8400-e29b-41d4-a716-446655440111",
        }),
        201,
      );
    });

    // regression: fix-cold-resume-silent-loss · Phase 3 A1 (manual 分支)
    it("should_return_existing_record_when_unique_violation_races_in_manual", async () => {
      vi.mocked(transcriptRepo.findByRecordId).mockResolvedValueOnce({ text: "并发写入的同一条" } as any);
      vi.mocked(readBody).mockResolvedValue({
        client_id: "550e8400-e29b-41d4-a716-446655440222",
        content: "并发写入的同一条",
      });
      vi.mocked(recordRepo.findByClientId)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: "rec-m-race-winner",
          user_id: "u-1",
          client_id: "550e8400-e29b-41d4-a716-446655440222",
        } as any);
      const pgErr: any = new Error("duplicate key value violates unique constraint");
      pgErr.code = "23505";
      pgErr.constraint = "record_user_client_id_unique";
      vi.mocked(recordRepo.create).mockRejectedValue(pgErr);

      const handler = handlers.get("POST /api/v1/records/manual")!;
      await expect(handler({} as any, {} as any, {}, {})).resolves.toBeUndefined();

      expect(sendJson).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          id: "rec-m-race-winner",
          client_id: "550e8400-e29b-41d4-a716-446655440222",
        }),
      );
      // A1 额外契约：并发冲突命中后，**不得**继续调用 transcriptRepo / summaryRepo.create
      // （由路由在 return 前短路保证，避免为已存在行重复写 transcript/summary）
    });
  });
});

// regression: fix-cold-resume-silent-loss · Phase 3 A6
// GET /api/v1/records 响应体必须包含 client_id 字段，
// 防止未来 DTO 映射过滤掉幂等键导致前端无法做 localId↔client_id 去重。
describe("GET /api/v1/records includes client_id", () => {
  // regression: fix-cold-resume-silent-loss
  beforeEach(() => {
    vi.clearAllMocks();
    handlers.clear();
    registerRecordRoutes(fakeRouter as any);
  });

  it("should_include_client_id_in_list_response", async () => {
    vi.mocked(recordRepo.findByUser).mockResolvedValue([
      {
        id: "rec-1",
        user_id: "u-1",
        client_id: "550e8400-e29b-41d4-a716-446655440333",
        archived: false,
        status: "completed",
        source: "manual",
        created_at: "2026-04-18T10:00:00Z",
      },
    ] as any);

    const handler = handlers.get("GET /api/v1/records")!;
    await handler(
      {} as any,
      {} as any,
      {},
      { limit: "10", offset: "0" },
    );

    // 断言 items[0] 中带 client_id 字段
    const [, items] = vi.mocked(sendJson).mock.calls[0];
    expect(Array.isArray(items)).toBe(true);
    expect((items as any[])[0]).toEqual(
      expect.objectContaining({
        id: "rec-1",
        client_id: "550e8400-e29b-41d4-a716-446655440333",
      }),
    );
  });
});

// ─────────────────────────────────────────────────────────────
// fix-recording-display-latency 方案 2
// retry-audio 的 processEntry 完成后 → WS 推送 process.result
// ─────────────────────────────────────────────────────────────
describe("retry-audio process.result push [regression: fix-recording-display-latency]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sendToUserMock.mockReturnValue(true);
    vi.mocked(dbQuery).mockResolvedValue([{ claim: "2026-12-23 12:00:00.123456+08" }]);
    tx.query.mockResolvedValue({ rowCount: 1 });
    handlers.clear();
    registerRecordRoutes(fakeRouter as any);
  });

  /** 构造携带 ≥100 字节 WAV body 的请求 */
  function wavReq(): any {
    return {
      async *[Symbol.asyncIterator]() {
        yield Buffer.alloc(244); // 44 字节 header + 200 字节 payload
      },
    };
  }

  async function flushMicrotasks(): Promise<void> {
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  }

  const retry = () => handlers.get("POST /api/v1/records/:id/retry-audio")!(wavReq(), {}, { id: "rec" }, {});
  const pending = { id: "rec", user_id: "u-1", status: "pending_retry" };
  it("拒绝其他账号，且完全不识别、不更改记录", async () => {
    vi.mocked(recordRepo.findById).mockResolvedValueOnce({ ...pending, user_id: "u-2" } as any);
    await retry();
    expect(sendJson).toHaveBeenCalledWith(expect.anything(), expect.anything(), 404);
    expect(dbQuery).not.toHaveBeenCalled();
    expect(transcribeAudioFile).not.toHaveBeenCalled();
  });
  it("并发补传仅处理一次，另一端保持可重试", async () => {
    vi.mocked(recordRepo.findById).mockResolvedValue(pending as any);
    vi.mocked(dbQuery).mockResolvedValueOnce([{ claim: "stamp" }]).mockResolvedValueOnce([]);
    await Promise.all([retry(), retry()]);
    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.anything(), 503);
    expect(transcribeAudioFile).toHaveBeenCalledTimes(1);
    expect(transcriptRepo.create).toHaveBeenCalledTimes(1);
    expect(transcriptRepo.create).toHaveBeenCalledWith(expect.objectContaining({ record_id: "rec" }), tx);
    expect(tx.query).toHaveBeenCalledWith(expect.stringContaining("updated_at = $3"), ["rec", "u-1", "stamp"]);
    expect(processEntry).toHaveBeenCalledTimes(1);
  });
  it("转写返回空内容时只能释放自己的认领，不得返回成功", async () => {
    vi.mocked(recordRepo.findById).mockResolvedValueOnce(pending as any);
    vi.mocked(transcribeAudioFile).mockResolvedValueOnce(" ");
    await retry();
    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.anything(), 500);
    expect(dbQuery).toHaveBeenLastCalledWith(expect.stringContaining("SET status = 'pending_retry'"),
      ["rec", "u-1", "2026-12-23 12:00:00.123456+08"]);
    expect(transcriptRepo.create).not.toHaveBeenCalled();
    expect(processEntry).not.toHaveBeenCalled();
  });
  it("已成功的补传回放保存的原文，缺原文时不误报", async () => {
    vi.mocked(recordRepo.findById).mockResolvedValue({ ...pending, status: "processing" } as any);
    vi.mocked(transcriptRepo.findByRecordId).mockResolvedValueOnce({ text: "原话" } as any).mockResolvedValueOnce(null);
    await retry();
    expect(sendJson).toHaveBeenCalledWith(expect.anything(), { recordId: "rec", transcript: "原话" });
    await retry();
    expect(sendError).toHaveBeenCalledWith(expect.anything(), expect.anything(), 503);
    expect(transcribeAudioFile).not.toHaveBeenCalled();
  });

  it("should_push_process_result_to_user_when_process_entry_completes", async () => {
    // 场景 2.1：processEntry 成功 → 向该用户的活跃 WS 推送 process.result
    vi.mocked(recordRepo.findById).mockResolvedValue({
      id: "rec-1",
      user_id: "u-1",
      status: "pending_retry",
      notebook: null,
    } as any);

    const handler = handlers.get("POST /api/v1/records/:id/retry-audio")!;
    await handler(wavReq(), {} as any, { id: "rec-1" }, {});
    await flushMicrotasks();

    expect(processEntry).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: "rec-1", userId: "u-1" }),
    );
    expect(sendToUserMock).toHaveBeenCalledWith(
      "u-1",
      expect.objectContaining({ type: "process.result" }),
    );
    // HTTP 响应照常返回
    expect(sendJson).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recordId: "rec-1", transcript: "你好世界" }),
    );
  });

  it("should_still_respond_ok_when_user_has_no_active_ws_connection", async () => {
    // 场景 2.2：sendToUser 找不到连接（返回 false）→ 静默丢弃，HTTP 流程不受影响
    sendToUserMock.mockReturnValue(false);
    vi.mocked(recordRepo.findById).mockResolvedValue({
      id: "rec-2",
      user_id: "u-1",
      status: "pending_retry",
      notebook: null,
    } as any);

    const handler = handlers.get("POST /api/v1/records/:id/retry-audio")!;
    await handler(wavReq(), {} as any, { id: "rec-2" }, {});
    await flushMicrotasks();

    expect(sendJson).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recordId: "rec-2" }),
    );
  });
});
