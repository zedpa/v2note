import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer, type ClientOptions } from "ws";
import { createQwenAsrSession, getQwenAsrEndpoint } from "./qwen-asr.js";

describe("手机短句 ASR 真实 WebSocket 回环", () => {
  let server: WebSocketServer;
  let url: string;
  const connect = vi.fn((_target: string, settings: ClientOptions) => new WebSocket(url, settings));
  const options = { apiKey: "synthetic-test-key", connect };
  beforeEach(async () => {
    vi.stubEnv("DASHSCOPE_BASE_URL", "");
    vi.stubEnv("GATEWAY_LOCAL_ONLY", "0");
    connect.mockClear();
    server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback address");
    url = "ws://127.0.0.1:" + address.port;
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it("缓存握手期间的首音，松手只发一次结束帧，保留改口、否定、专名和尾音", async () => {
    const audio: Buffer[] = [];
    const commands: any[] = [];
    const onSentence = vi.fn();
    let auth: string | undefined;
    server.on("connection", (ws, req) => {
      auth = req.headers.authorization;
      ws.on("message", (bytes, binary) => {
        if (binary) return void audio.push(Buffer.from(bytes as Buffer));
        const cmd = JSON.parse(bytes.toString());
        commands.push(cmd);
        const emit = (event: string, sentence?: object, task_id = cmd.header.task_id) =>
          ws.send(JSON.stringify({ header: { event, task_id }, payload: { output: { sentence } } }));
        if (cmd.header.action === "run-task") return emit("task-started");
        emit("result-generated", { sentence_id: 1, sentence_end: true, text: "其他录音" }, "unrelated");
        emit("result-generated", { heartbeat: true, sentence_id: 1, sentence_end: true, text: "心跳" });
        emit("result-generated", { sentence_id: 1, sentence_end: false, end_time: 11, text: "周五" });
        emit("result-generated", { sentence_id: 2, sentence_end: true, text: "通知小王。" });
        emit("result-generated", { sentence_id: 1, sentence_end: true, text: "周五，不对，周六下午三点。" });
        emit("result-generated", { sentence_id: 2, sentence_end: true, text: "不要通知 Qwen 组的王玥。" });
        emit("result-generated", { sentence_id: 1, sentence_end: false, text: "迟到的片段" });
        emit("task-finished");
      });
    });
    const rec = createQwenAsrSession({ ...options, onSentence });
    const pcm = Buffer.alloc(6814, 23);
    pcm[0] = 1;
    pcm[6813] = 2;
    rec.write(pcm.subarray(0, 8));
    rec.write(pcm.subarray(8));
    const done = rec.finish();
    rec.write(Buffer.from([9, 9]));
    expect(rec.finish()).toBe(done);
    await expect(done).resolves.toBe("周五，不对，周六下午三点。不要通知 Qwen 组的王玥。");
    expect(onSentence.mock.calls.map(([s]) => s.text)).toEqual([
      "周五", "通知小王。", "周五，不对，周六下午三点。", "不要通知 Qwen 组的王玥。",
    ]);
    expect(onSentence.mock.calls[0][0].final).toBe(false);
    expect(auth).toBe("Bearer synthetic-test-key");
    expect(connect.mock.calls[0][0]).toBe("wss://dashscope.aliyuncs.com/api-ws/v1/inference");
    expect(commands.map(c => c.header.action)).toEqual(["run-task", "finish-task"]);
    expect(commands[0].header.task_id).toBeTruthy();
    expect(commands[1].header.task_id).toBe(commands[0].header.task_id);
    expect(commands[0].payload).toMatchObject({
      task_group: "audio", task: "asr", function: "recognition", model: "qwen-audio-3.1-asr-flash-message",
      parameters: { sample_rate: 16000, format: "pcm", vad_model: "near_meeting_16k",
        intermediate_result_enabled: true, disfluency_removal_enabled: false },
    });
    expect(commands[0].payload.parameters).not.toHaveProperty("vocabulary_id");
    expect(Buffer.concat(audio).equals(pcm)).toBe(true);
  });

  it.each(["task-failed", "early-close", "no-final", "timeout"])("异常不会把半句话认作成功 %s", async mode => {
    server.on("connection", ws => ws.once("message", raw => {
      const { task_id } = JSON.parse(raw.toString()).header;
      const send = (event: string) => ws.send(JSON.stringify({
        header: { event, task_id, error_message: "synthetic-test-key" },
        payload: { output: { sentence: { sentence_id: 1, sentence_end: false, text: "未定稿" } } },
      }));
      if (mode === "early-close") return ws.close();
      if (mode === "timeout") return;
      if (mode === "task-failed") return send("task-failed");
      send("task-started");
      send("result-generated");
      send("task-finished");
    }));
    const rec = createQwenAsrSession({ ...options, timeoutMs: mode === "timeout" ? 90 : 2500 });
    rec.write(Buffer.alloc(3200));
    const err = await rec.finish().catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).not.toContain("synthetic-test-key");
    expect(err.message).toMatch(({ "task-failed": /task failed/, "early-close": /closed/, "no-final": /no final/, timeout: /timeout/ } as Record<string, RegExp>)[mode]);
  });

  it("取消后松手不再提交", async () => {
    const rec = createQwenAsrSession(options);
    rec.write(Buffer.alloc(128));
    rec.cancel();
    await expect(rec.finish()).rejects.toThrow(/cancel/);
  });

  it("本地隔离模式和非供应商地址均不连接", () => {
    vi.stubEnv("GATEWAY_LOCAL_ONLY", "1");
    expect(() => createQwenAsrSession(options)).toThrow(/disabled/);
    expect(connect).not.toHaveBeenCalled();
    expect(() => getQwenAsrEndpoint("https://dashscope.aliyuncs.com.example.org")).toThrow();
    expect(getQwenAsrEndpoint("https://work.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"))
      .toBe("wss://work.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference");
  });
});
