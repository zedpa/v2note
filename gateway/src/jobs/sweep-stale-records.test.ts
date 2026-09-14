/**
 * 僵尸清扫单元测试
 *
 * regression: fix-oss-image-traffic-storm
 * 锚点：spec 场景 3、行为 3 —— uploading 30 分钟阈值 + 并发幂等
 *
 * regression: fix-processing-stuck
 * 锚点：spec 场景 2.1/2.2/2.3 —— processing 独立 10 分钟阈值 +
 * 无 transcript 的 processing 僵尸分流到 pending_retry（本地音频可重试），
 * 有 transcript 的 processing 僵尸置 failed。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// mock pool.query
let queryMock: ReturnType<typeof vi.fn>;
vi.mock("../db/pool.js", () => ({
  query: (...args: unknown[]) => (queryMock as any)(...args),
}));

describe("sweepStaleRecords [regression: fix-oss-image-traffic-storm]", () => {
  beforeEach(() => {
    queryMock = vi.fn();
    delete process.env.STALE_THRESHOLD_MS;
    delete process.env.STALE_SWEEP_MS;
    delete process.env.STALE_PROCESSING_THRESHOLD_MS;
  });

  it("should_return_swept_count_matching_returning_rows", async () => {
    queryMock.mockResolvedValue([{ id: "r1" }, { id: "r2" }, { id: "r3" }]);
    const { sweepStaleRecords } = await import("./sweep-stale-records.js");
    const result = await sweepStaleRecords();
    expect(result.swept).toBe(3);
  });

  it("should_pass_threshold_seconds_as_interval", async () => {
    queryMock.mockResolvedValue([]);
    const { sweepStaleRecords } = await import("./sweep-stale-records.js");
    await sweepStaleRecords(30 * 60 * 1000); // 30 min（uploading 阈值）
    const [, params] = queryMock.mock.calls[0];
    expect(params[0]).toBe(1800); // uploading: 30*60 = 1800 s
  });

  it("should_return_zero_when_no_stale_records", async () => {
    queryMock.mockResolvedValue([]);
    const { sweepStaleRecords } = await import("./sweep-stale-records.js");
    const result = await sweepStaleRecords();
    expect(result.swept).toBe(0);
  });

  it("should_be_idempotent_across_concurrent_calls", async () => {
    // 第一次返回行，第二次空（第一次已 UPDATE）
    queryMock
      .mockResolvedValueOnce([{ id: "r1" }, { id: "r2" }])
      .mockResolvedValueOnce([]);
    const { sweepStaleRecords } = await import("./sweep-stale-records.js");
    const [a, b] = await Promise.all([sweepStaleRecords(), sweepStaleRecords()]);
    expect(a.swept + b.swept).toBe(2);
  });

  it("should_read_threshold_from_env_when_provided", async () => {
    process.env.STALE_THRESHOLD_MS = "5000"; // 5s
    vi.resetModules();
    queryMock.mockResolvedValue([]);
    const { sweepStaleRecords, getStaleThresholdMs } = await import(
      "./sweep-stale-records.js"
    );
    expect(getStaleThresholdMs()).toBe(5000);
    await sweepStaleRecords();
    const [, params] = queryMock.mock.calls[0];
    expect(params[0]).toBe(5);
  });
});

describe("sweepStaleRecords 分流 [regression: fix-processing-stuck]", () => {
  beforeEach(() => {
    queryMock = vi.fn();
    delete process.env.STALE_THRESHOLD_MS;
    delete process.env.STALE_SWEEP_MS;
    delete process.env.STALE_PROCESSING_THRESHOLD_MS;
  });

  // 场景 2.1/2.2：processing 阈值独立，默认 10 分钟（600s），uploading 保持 30 分钟
  it("should_use_10min_default_threshold_for_processing_and_30min_for_uploading", async () => {
    queryMock.mockResolvedValue([]);
    const { sweepStaleRecords, getStaleProcessingThresholdMs } = await import(
      "./sweep-stale-records.js"
    );
    expect(getStaleProcessingThresholdMs()).toBe(600_000);
    await sweepStaleRecords();
    const [, params] = queryMock.mock.calls[0];
    expect(params).toEqual([1800, 600]); // [uploading秒, processing秒]
  });

  // 场景 2.1：无 transcript 的 processing 僵尸 → pending_retry
  it("should_route_processing_zombies_without_transcript_to_pending_retry", async () => {
    queryMock.mockResolvedValue([]);
    const { sweepStaleRecords } = await import("./sweep-stale-records.js");
    await sweepStaleRecords();
    const [sql] = queryMock.mock.calls[0];
    // 分流逻辑：pending_retry + NOT EXISTS transcript 判定
    expect(sql).toMatch(/pending_retry/);
    expect(sql).toMatch(/NOT EXISTS[\s\S]*transcript/i);
  });

  // 场景 2.2/2.3：有 transcript 的 processing 僵尸与 uploading 僵尸 → failed
  it("should_mark_processing_with_transcript_and_uploading_as_failed", async () => {
    queryMock.mockResolvedValue([]);
    const { sweepStaleRecords } = await import("./sweep-stale-records.js");
    await sweepStaleRecords();
    const [sql] = queryMock.mock.calls[0];
    // CASE 分流：不满足 pending_retry 条件的落到 failed
    expect(sql).toMatch(/CASE[\s\S]*pending_retry[\s\S]*failed[\s\S]*END/i);
    expect(sql).toMatch(/'uploading'/);
    expect(sql).toMatch(/'processing'/);
  });

  // 边界：processing 阈值可通过 env 调整
  it("should_read_processing_threshold_from_env_when_provided", async () => {
    process.env.STALE_PROCESSING_THRESHOLD_MS = "60000"; // 60s
    vi.resetModules();
    queryMock.mockResolvedValue([]);
    const { sweepStaleRecords, getStaleProcessingThresholdMs } = await import(
      "./sweep-stale-records.js"
    );
    expect(getStaleProcessingThresholdMs()).toBe(60_000);
    await sweepStaleRecords();
    const [, params] = queryMock.mock.calls[0];
    expect(params[1]).toBe(60);
  });
});
