import { randomUUID } from "node:crypto";
import { WebSocket, type ClientOptions } from "ws";

export const DEFAULT_ASR_MODEL = "qwen-audio-3.1-asr-flash-message";
const INFERENCE_PATH = "/api-ws/v1/inference";
const DEFAULT_HOST = "dashscope.aliyuncs.com";
const WORKSPACE_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/;
const AUDIO_FRAME_BYTES = 3200;
// Quick capture supports five minutes. Allow for RIFF headers and ancillary chunks.
export const MAX_ASR_UPLOAD_BYTES = 5 * 60 * 32000 + 64 * 1024;
const START_TIMEOUT_MS = 10_000;
const SESSION_TIMEOUT_MS = 150_000;
const FINISH_TIMEOUT_MS = 15_000;

export interface QwenAsrSentence {
  sentenceId: number;
  text: string;
  final: boolean;
  beginTime?: number;
  endTime?: number;
}

interface QwenAsrOptions {
  apiKey: string;
  taskId?: string;
  format?: "pcm" | "wav";
  timeoutMs?: number;
  onSentence?: (sentence: QwenAsrSentence) => void;
  connect?: (url: string, options: ClientOptions) => WebSocket;
}

export interface QwenAsrSession {
  write(chunk: Buffer): void;
  finish(): Promise<string>;
  cancel(): void;
  result: Promise<string>;
}

interface ServerEvent {
  header?: { task_id?: string; event?: string; error_code?: string };
  payload?: {
    output?: {
      sentence?: {
        sentence_id?: number;
        text?: string;
        sentence_end?: boolean;
        sentence_begin?: boolean;
        heartbeat?: boolean;
        begin_time?: number | null;
        end_time?: number | null;
      };
    };
  };
}

export function getQwenAsrEndpoint(baseUrl = process.env.DASHSCOPE_BASE_URL): string {
  if (!baseUrl?.trim()) return `wss://${DEFAULT_HOST}${INFERENCE_PATH}`;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Invalid DASHSCOPE_BASE_URL for ASR");
  }
  if (
    !["https:", "wss:"].includes(url.protocol) || url.username || url.password ||
    url.port || url.search || url.hash ||
    (url.hostname !== DEFAULT_HOST && !WORKSPACE_HOST.test(url.hostname))
  ) {
    throw new Error("Invalid DASHSCOPE_BASE_URL for ASR");
  }
  return `wss://${url.hostname}${INFERENCE_PATH}`;
}

export function createQwenAsrSession(options: QwenAsrOptions): QwenAsrSession {
  if (process.env.GATEWAY_LOCAL_ONLY === "1") throw new Error("ASR is disabled in the local gateway");
  const { apiKey, taskId = randomUUID(), format = "pcm", timeoutMs, onSentence } = options;
  const outbound = options.connect ?? ((url, settings) => new WebSocket(url, settings));
  const ws = outbound(getQwenAsrEndpoint(), {
    headers: { Authorization: `Bearer ${apiKey}` },
    followRedirects: false,
    perMessageDeflate: false,
    maxPayload: 1024 * 1024,
  });

  let resolveResult!: (text: string) => void;
  let rejectResult!: (error: Error) => void;
  const result = new Promise<string>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  // Rejection may precede the first call to finish(). The caller can still await it.
  void result.catch(() => {});

  const finalSentences = new Map<number, string>();
  const pending: Buffer[] = [];
  let pendingBytes = 0;
  let started = false;
  let finishRequested = false;
  let finishSent = false;
  let settled = false;
  const timeout = () => fail(new Error("ASR transcribe timeout"));
  const deadline = setTimeout(timeout, timeoutMs ?? SESSION_TIMEOUT_MS);
  const startDeadline = setTimeout(timeout, START_TIMEOUT_MS);
  let finishDeadline: ReturnType<typeof setTimeout> | undefined;

  function release() {
    settled = true;
    pending.length = 0;
    pendingBytes = 0;
    finalSentences.clear();
    clearTimeout(deadline);
    clearTimeout(startDeadline);
    clearTimeout(finishDeadline);
  }

  function fail(error: Error) {
    if (settled) return;
    release();
    rejectResult(error);
    ws.terminate();
  }

  function send(data: string | Buffer) {
    if (settled) return;
    if (ws.readyState !== WebSocket.OPEN) {
      fail(new Error("ASR connection closed before task finished"));
      return;
    }
    try {
      ws.send(data, (err) => {
        if (err) fail(new Error("ASR connection write failed"));
      });
    } catch {
      fail(new Error("ASR connection write failed"));
    }
  }

  function sendAudio(chunk: Buffer) {
    for (let offset = 0; offset < chunk.length && !settled; offset += AUDIO_FRAME_BYTES) {
      send(chunk.subarray(offset, offset + AUDIO_FRAME_BYTES));
    }
  }

  function sendFinish() {
    if (!started || !finishRequested || finishSent || settled) return;
    finishSent = true;
    send(JSON.stringify({
      header: { action: "finish-task", task_id: taskId, streaming: "duplex" },
      payload: { input: {} },
    }));
  }

  ws.on("error", () => fail(new Error("ASR connection failed")));
  ws.on("close", () => fail(new Error("ASR connection closed before task finished")));
  ws.once("open", () => {
    send(JSON.stringify({
      header: { action: "run-task", task_id: taskId, streaming: "duplex" },
      payload: {
        task_group: "audio",
        task: "asr",
        function: "recognition",
        model: DEFAULT_ASR_MODEL,
        parameters: {
          format,
          sample_rate: 16000,
          vad_model: "near_meeting_16k",
          intermediate_result_enabled: true,
          disfluency_removal_enabled: false,
        },
        input: {},
      },
    }));
  });
  ws.on("message", (data, isBinary) => {
    if (settled || isBinary) return;
    let event: ServerEvent;
    try {
      event = JSON.parse(data.toString());
    } catch {
      fail(new Error("Invalid ASR server response"));
      return;
    }
    const header = event?.header;
    if (header?.task_id !== taskId) return;

    switch (header.event) {
      case "task-started":
        if (started) return;
        started = true;
        clearTimeout(startDeadline);
        for (const chunk of pending) sendAudio(chunk);
        pending.length = 0;
        pendingBytes = 0;
        sendFinish();
        break;

      case "result-generated": {
        const sentence = event.payload?.output?.sentence;
        if (!started || !sentence || sentence.heartbeat) return;
        const { sentence_id: sentenceId, text, sentence_end: final } = sentence;
        if (typeof sentenceId !== "number" || !Number.isSafeInteger(sentenceId) || sentenceId < 1 ||
          typeof text !== "string" || typeof final !== "boolean" || (!text && sentence.sentence_begin)) return;
        if (final) finalSentences.set(sentenceId, text);
        else if (finalSentences.has(sentenceId)) return;
        try {
          onSentence?.({
            sentenceId,
            text,
            final,
            beginTime: sentence.begin_time ?? undefined,
            endTime: sentence.end_time ?? undefined,
          });
        } catch {
          fail(new Error("Could not deliver ASR result"));
        }
        break;
      }

      case "task-finished": {
        if (!finishSent) {
          fail(new Error("ASR task finished before all audio was sent"));
          return;
        }
        const transcript = [...finalSentences].sort(([a], [b]) => a - b).map(([, text]) => text).join("");
        if (!transcript.trim()) {
          fail(new Error("ASR returned no final transcript"));
          return;
        }
        release();
        resolveResult(transcript);
        ws.close();
        break;
      }

      case "task-failed": {
        // Server messages may echo request contents. Expose only a bounded error code.
        const code = header.error_code;
        const suffix = typeof code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? ` (${code})` : "";
        fail(new Error(`ASR task failed${suffix}`));
        break;
      }
    }
  });

  return {
    result,
    write(chunk) {
      if (settled || finishRequested || chunk.length === 0) return;
      if (pendingBytes + ws.bufferedAmount + chunk.length > MAX_ASR_UPLOAD_BYTES) {
        fail(new Error("ASR audio buffer limit exceeded"));
        return;
      }
      if (started) {
        sendAudio(chunk);
      } else {
        pendingBytes += chunk.length;
        pending.push(Buffer.from(chunk));
      }
    },
    finish() {
      if (!finishRequested && !settled) {
        finishRequested = true;
        if (timeoutMs === undefined) finishDeadline = setTimeout(timeout, FINISH_TIMEOUT_MS);
        sendFinish();
      }
      return result;
    },
    cancel() {
      fail(new Error("ASR cancelled"));
    },
  };
}
