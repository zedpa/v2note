import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { WebSocketServer, WebSocket } from "ws";

const loop = vi.hoisted(() => ({ url: "" }));
vi.mock("../lib/qwen-asr.js", async original => {
  const actual = await original<typeof import("../lib/qwen-asr.js")>();
  return {
    ...actual,
    createQwenAsrSession: (options: Parameters<typeof actual.createQwenAsrSession>[0]) =>
      actual.createQwenAsrSession({ ...options, connect: (_, settings) => new WebSocket(loop.url, settings) }),
  };
});
vi.mock("../db/repositories/index.js", () => ({ recordRepo: { create: vi.fn() }, transcriptRepo: { create: vi.fn() } }));
vi.mock("./process.js", () => ({ processEntry: vi.fn() }));
vi.mock("../cognitive/vocabulary-sync.js", () => ({ getVocabularyIdForDevice: vi.fn() }));
import { getVocabularyIdForDevice } from "../cognitive/vocabulary-sync.js";
import { recordRepo } from "../db/repositories/index.js";
import { cancelASR, hasASRSession, sendAudioChunk, startASR, stopASR, transcribeAudioFile } from "./asr.js";

describe("手机录音走默认模型", () => {
  let server: WebSocketServer;
  const pcm = Buffer.alloc(32000, 31);
  const phrase = "明天不去，改到下周三 15 点。";
  const formats: string[] = [];
  const audio: Buffer[] = [];
  const events: any[] = [];
  const app = { readyState: 1, send: (raw: string) => events.push(JSON.parse(raw)) } as unknown as WebSocket;
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv("ASR_MODEL", undefined);
    vi.stubEnv("DASHSCOPE_API_KEY", "synthetic-only");
    vi.stubEnv("DASHSCOPE_BASE_URL", "");
    vi.stubEnv("GATEWAY_LOCAL_ONLY", "0");
    formats.length = audio.length = events.length = 0;
    server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Missing loopback address");
    loop.url = "ws://127.0.0.1:" + addr.port;
    server.on("connection", ws => ws.on("message", (data, binary) => {
      if (binary) return void audio.push(Buffer.from(data as Buffer));
      const { header, payload } = JSON.parse(data.toString());
      const emit = (event: string, sentence?: object) => ws.send(JSON.stringify({
        header: { event, task_id: header.task_id }, payload: { output: { sentence } },
      }));
      if (header.action === "run-task") {
        formats.push(payload.parameters.format);
        emit("task-started");
        return;
      }
      emit("result-generated", { sentence_id: 1, sentence_end: false, text: "明天" });
      emit("result-generated", { sentence_id: 1, sentence_end: true, text: phrase, end_time: 1000 });
      emit("task-finished");
    }));
  });
  afterEach(async () => {
    cancelASR("synthetic", app);
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
    vi.unstubAllEnvs();
  });
  it.each(["realtime", "upload"] as const)("兼容原手机协议 %s，纯转写不写记录", async mode => {
    await startASR(app, "synthetic", undefined, mode, undefined, undefined, "chat", false);
    sendAudioChunk("synthetic", Buffer.alloc(100), {} as WebSocket);
    sendAudioChunk("synthetic", pcm, app);
    await stopASR(app, "synthetic");
    await vi.waitFor(() => expect(events.some(e => e.type === "asr.done")).toBe(true));
    expect(events.at(-1)).toMatchObject({ type: "asr.done", payload: { transcript: phrase, recordId: "" } });
    expect(formats).toEqual([mode === "upload" ? "wav" : "pcm"]);
    const bytes = Buffer.concat(audio);
    if (mode === "upload") expect(bytes.subarray(0, 4).toString()).toBe("RIFF");
    else expect(events).toContainEqual(expect.objectContaining({ type: "asr.sentence",
      payload: expect.objectContaining({ sentenceId: 1, text: phrase }) }));
    expect(bytes.subarray(mode === "upload" ? 44 : 0).equals(pcm)).toBe(true);
    expect(getVocabularyIdForDevice).not.toHaveBeenCalled();
    expect(recordRepo.create).not.toHaveBeenCalled();
    expect(hasASRSession("synthetic")).toBe(false);
  });
  it("五分钟快捷录音重试不截断", async () => {
    const wav = Buffer.alloc(44 + 300 * 32000, 5);
    wav.write("RIFF");
    wav[wav.length - 1] = 9;
    await expect(transcribeAudioFile(wav, undefined, { userId: "synthetic" })).resolves.toBe(phrase);
    expect(Buffer.concat(audio).equals(wav)).toBe(true);
    expect(formats).toEqual(["wav"]);
    expect(getVocabularyIdForDevice).not.toHaveBeenCalled();
  });
  it("本地模式阻止两条上传路径", async () => {
    vi.stubEnv("GATEWAY_LOCAL_ONLY", "1");
    await startASR(app, "synthetic");
    expect(events[0].type).toBe("asr.error");
    expect(hasASRSession("synthetic")).toBe(false);
    await expect(transcribeAudioFile(pcm)).rejects.toThrow(/disabled/);
    expect(server.clients.size).toBe(0);
  });
});
