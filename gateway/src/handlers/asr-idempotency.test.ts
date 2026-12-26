/**
 * regression: fix-recording-display-latency 方案 1
 *
 * createRecordAndProcess — client_id 幂等建单 + 23505 竞态回退
 *
 * 场景 1.3：WS 建单与 HTTP 推送竞态时，唯一约束保证只存在一条 record：
 *   - 已有 record 为 pending_retry → WS 侧接管（写 transcript + processEntry）
 *   - 已有 record 为 processing/completed → 只回 asr.done 携带已有 recordId
 * 场景 1.1：session 带 clientId 时 record 带 client_id 创建
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const tx = vi.hoisted(() => ({ query: vi.fn().mockResolvedValue({ rowCount: 1 }), release: vi.fn() }));
vi.mock("../db/pool.js", () => ({ getPool: () => ({ connect: async () => tx }) }));

vi.mock("../db/repositories/index.js", () => ({
  recordRepo: {
    create: vi.fn(),
    updateFields: vi.fn().mockResolvedValue(undefined),
    findByClientId: vi.fn(),
  },
  transcriptRepo: {
    create: vi.fn().mockResolvedValue({}),
    findByRecordId: vi.fn(),
  },
}));

vi.mock("./process.js", () => ({
  processEntry: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("../cognitive/vocabulary-sync.js", () => ({
  getVocabularyIdForDevice: vi.fn().mockResolvedValue(""),
}));

import { recordRepo, transcriptRepo } from "../db/repositories/index.js";
import { processEntry } from "./process.js";
import { createRecordAndProcess } from "./asr.js";

/** 构造一个 mock WS（readyState=OPEN） */
function mockWs() {
  return { readyState: 1, send: vi.fn() } as any;
}

/** 构造最小可用 session（audioBytes=0 跳过 OSS 分支） */
function mockSession(overrides: Record<string, unknown> = {}): any {
  return {
    userId: "u-1",
    sourceContext: "timeline",
    forceCommand: false,
    locationText: undefined,
    notebook: undefined,
    audioBytes: 0,
    audioFile: "",
    audioStream: { destroyed: true, destroy: vi.fn() },
    ...overrides,
  };
}

function pg23505(): any {
  const e: any = new Error("duplicate key value violates unique constraint");
  e.code = "23505";
  e.constraint = "record_user_client_id_unique";
  return e;
}

/** 从 mock ws 的发送记录中找指定类型的消息 */
function sentOfType(ws: ReturnType<typeof mockWs>, type: string): any[] {
  return ws.send.mock.calls
    .map((c: any[]) => JSON.parse(c[0] as string))
    .filter((m: any) => m.type === type);
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
}

describe("createRecordAndProcess client_id idempotency [regression: fix-recording-display-latency]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should_create_record_with_client_id_when_session_has_clientId", async () => {
    // 场景 1.1：asr.start 携带 clientId → record 带 client_id 创建
    const ws = mockWs();
    vi.mocked(recordRepo.create).mockResolvedValue({ id: "rec-new" } as any);

    await createRecordAndProcess(
      ws,
      mockSession({ clientId: "cid-uuid-1" }),
      "你好世界",
      3,
    );

    expect(recordRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: "u-1",
        client_id: "cid-uuid-1",
        status: "processing",
      }),
      tx,
    );
    expect(transcriptRepo.create).toHaveBeenCalledWith(expect.objectContaining({ record_id: "rec-new" }), tx);
    expect(tx.query.mock.calls.map(([sql]) => sql)).toEqual(["BEGIN", "COMMIT"]);

    const dones = sentOfType(ws, "asr.done");
    expect(dones).toHaveLength(1);
    expect(dones[0].payload.recordId).toBe("rec-new");
  });

  it("原文写入失败时回滚，不回成功也不触发处理", async () => {
    const ws = mockWs();
    vi.mocked(recordRepo.create).mockResolvedValueOnce({ id: "rec-rollback" } as any);
    vi.mocked(transcriptRepo.create).mockRejectedValueOnce(new Error("storage full"));
    await expect(createRecordAndProcess(ws, mockSession(), "不能丢", 1)).rejects.toThrow("storage full");
    expect(tx.query.mock.calls.map(([sql]) => sql)).toEqual(["BEGIN", "ROLLBACK"]);
    expect(tx.release).toHaveBeenCalledTimes(1);
    expect(sentOfType(ws, "asr.done")).toHaveLength(0);
    expect(processEntry).not.toHaveBeenCalled();
  });

  it("should_not_attach_client_id_when_session_lacks_clientId", async () => {
    // 向后兼容：无 clientId 时行为与现状一致（record 不带 client_id）
    const ws = mockWs();
    vi.mocked(recordRepo.create).mockResolvedValue({ id: "rec-plain" } as any);

    await createRecordAndProcess(ws, mockSession(), "你好世界", 3);

    const createArgs = vi.mocked(recordRepo.create).mock.calls[0][0] as any;
    expect(createArgs.client_id).toBeUndefined();
    expect(recordRepo.findByClientId).not.toHaveBeenCalled();
  });

  it("should_takeover_pending_retry_record_when_unique_violation_race_occurs", async () => {
    // 场景 1.3：HTTP 推送已先建单（pending_retry）→ WS 侧接管
    const ws = mockWs();
    vi.mocked(recordRepo.create).mockRejectedValue(pg23505());
    vi.mocked(recordRepo.findByClientId).mockResolvedValue({
      id: "rec-existing",
      user_id: "u-1",
      client_id: "cid-uuid-1",
      status: "pending_retry",
    } as any);

    await createRecordAndProcess(
      ws,
      mockSession({ clientId: "cid-uuid-1" }),
      "你好世界",
      3,
    );
    await flushMicrotasks();

    // 接管：写 transcript 到已有 record
    expect(transcriptRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ record_id: "rec-existing", text: "你好世界" }),
      tx,
    );
    // 状态置 processing
    expect(tx.query).toHaveBeenCalledWith(
      expect.stringMatching(/SET status = 'processing'.*user_id = .*status = 'pending_retry'/),
      ["rec-existing", "u-1"],
    );
    // 照常触发 processEntry，带已有 recordId
    expect(processEntry).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: "rec-existing", userId: "u-1" }),
    );
    // asr.done 携带已有 recordId
    const dones = sentOfType(ws, "asr.done");
    expect(dones).toHaveLength(1);
    expect(dones[0].payload.recordId).toBe("rec-existing");
    expect(dones[0].payload.transcript).toBe("你好世界");
  });

  it("should_only_reply_asr_done_when_existing_record_already_processing", async () => {
    vi.mocked(transcriptRepo.findByRecordId).mockResolvedValueOnce({ text: "数据库原话" } as any);
    // 场景 1.3 另一分支：已有 record 已 processing/completed → 不重复接管
    const ws = mockWs();
    vi.mocked(recordRepo.create).mockRejectedValue(pg23505());
    vi.mocked(recordRepo.findByClientId).mockResolvedValue({
      id: "rec-existing",
      user_id: "u-1",
      client_id: "cid-uuid-1",
      status: "processing",
    } as any);

    await createRecordAndProcess(
      ws,
      mockSession({ clientId: "cid-uuid-1" }),
      "你好世界",
      3,
    );
    await flushMicrotasks();

    // 不写 transcript、不触发 processEntry
    expect(transcriptRepo.create).not.toHaveBeenCalled();
    expect(processEntry).not.toHaveBeenCalled();
    // 只回 asr.done 携带已有 recordId
    const dones = sentOfType(ws, "asr.done");
    expect(dones[0].payload.transcript).toBe("数据库原话");
    expect(dones).toHaveLength(1);
    expect(dones[0].payload.recordId).toBe("rec-existing");
  });

  it("should_rethrow_when_unique_violation_but_no_existing_record_found", async () => {
    // 边界：23505 但 findByClientId 找不到（理论上不可能，防御性）→ 原样抛出
    const ws = mockWs();
    vi.mocked(recordRepo.create).mockRejectedValue(pg23505());
    vi.mocked(recordRepo.findByClientId).mockResolvedValue(null);

    await expect(
      createRecordAndProcess(ws, mockSession({ clientId: "cid-uuid-1" }), "你好", 3),
    ).rejects.toMatchObject({ code: "23505" });
  });
});
