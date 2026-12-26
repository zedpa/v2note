/**
 * transcribeAudioFile 超时保护 — 单元测试
 *
 * spec: fix-processing-stuck.md 场景 1.1
 * regression: fix-processing-stuck
 *
 * 场景：Python DashScope 文件识别进程挂起（网络停滞/机器休眠）时，
 * Promise 永不 settle → record 永远卡在 processing。
 * 修复：默认 120s 超时（env ASR_TRANSCRIBE_TIMEOUT_MS 可调），
 * 超时 kill 子进程并 reject "ASR transcribe timeout"。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";

// ── Mock 依赖（与 asr-idempotency.test.ts 同策略） ──

vi.mock("../db/repositories/index.js", () => ({
  recordRepo: { create: vi.fn(), updateFields: vi.fn(), findByClientId: vi.fn() },
  transcriptRepo: { create: vi.fn() },
}));

vi.mock("./process.js", () => ({
  processEntry: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("../cognitive/vocabulary-sync.js", () => ({
  getVocabularyIdForDevice: vi.fn().mockResolvedValue(""),
}));

// mock spawn：返回可控的假子进程
vi.mock("node:child_process", async (importOriginal) => {
  const orig = await importOriginal<typeof import("node:child_process")>();
  return { ...orig, spawn: vi.fn() };
});

import { spawn } from "node:child_process";
import { transcribeAudioFile } from "./asr.js";

/** 假 Python 子进程：stdout/stderr 为 EventEmitter，进程本身也是 EventEmitter */
class FakeProc extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  stdin = Object.assign(new EventEmitter(), { write: vi.fn(), end: vi.fn() });
  kill = vi.fn();
}

let fakePy: FakeProc;

beforeEach(() => {
  vi.stubEnv("ASR_MODEL", "fun-asr-realtime");
  vi.useFakeTimers();
  process.env.DASHSCOPE_API_KEY = "test-key";
  delete process.env.ASR_TRANSCRIBE_TIMEOUT_MS;
  fakePy = new FakeProc();
  vi.mocked(spawn).mockReturnValue(fakePy as any);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  delete process.env.DASHSCOPE_API_KEY;
  delete process.env.ASR_TRANSCRIBE_TIMEOUT_MS;
  vi.clearAllMocks();
});

const wav = Buffer.from("fake-wav-data");

describe("transcribeAudioFile 超时 [regression: fix-processing-stuck]", () => {
  // 场景 1.1：进程挂起超过 120s → reject 超时错误并 kill 子进程
  it("should_reject_timeout_error_and_kill_process_when_python_hangs_past_120s", async () => {
    const p = transcribeAudioFile(wav);
    const assertion = expect(p).rejects.toThrow("ASR transcribe timeout");

    await vi.advanceTimersByTimeAsync(120_000);

    await assertion;
    expect(fakePy.kill).toHaveBeenCalledWith("SIGKILL");
  });

  // 边界：超时时间可通过 env 调整
  it("should_respect_ASR_TRANSCRIBE_TIMEOUT_MS_env_when_set", async () => {
    process.env.ASR_TRANSCRIBE_TIMEOUT_MS = "5000";
    const p = transcribeAudioFile(wav);
    const assertion = expect(p).rejects.toThrow("ASR transcribe timeout");

    // 4999ms 时尚未超时
    await vi.advanceTimersByTimeAsync(4999);
    expect(fakePy.kill).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await assertion;
    expect(fakePy.kill).toHaveBeenCalledWith("SIGKILL");
  });

  // 边界：正常完成 → resolve 且超时定时器被清理
  it("should_resolve_text_and_clear_timer_when_python_completes_normally", async () => {
    const p = transcribeAudioFile(wav);

    fakePy.stdout.emit("data", Buffer.from(JSON.stringify({ text: "你好世界" })));
    fakePy.emit("close", 0);

    await expect(p).resolves.toBe("你好世界");
    // 定时器已清理，推进时间不会引发任何副作用
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(fakePy.kill).not.toHaveBeenCalled();
  });

  // 边界：超时 kill 后 python close 事件再触发 → Promise 已 settle，二次回调无害
  it("should_ignore_late_close_event_after_timeout_rejection", async () => {
    const p = transcribeAudioFile(wav);
    const assertion = expect(p).rejects.toThrow("ASR transcribe timeout");

    await vi.advanceTimersByTimeAsync(120_000);
    await assertion;

    // kill 触发的 close 事件迟到：不应抛错、不应改变已 settle 的结果
    expect(() => {
      fakePy.stdout.emit("data", Buffer.from(JSON.stringify({ text: "迟到的结果" })));
      fakePy.emit("close", 0);
    }).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });

  // 边界：非零退出码 → 原有错误路径不变（且清理定时器）
  it("should_reject_with_exit_code_error_when_python_exits_nonzero", async () => {
    const p = transcribeAudioFile(wav);
    const assertion = expect(p).rejects.toThrow(/Python ASR exited with code 1/);

    fakePy.emit("close", 1);

    await assertion;
    expect(vi.getTimerCount()).toBe(0);
    expect(fakePy.kill).not.toHaveBeenCalled();
  });
});
