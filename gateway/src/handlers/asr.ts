import { WebSocket as WsWebSocket } from "ws";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { createWriteStream, readFileSync, unlinkSync, mkdirSync, readdirSync, type WriteStream } from "node:fs";
import { recordRepo } from "../db/repositories/index.js";
import { transcriptRepo } from "../db/repositories/index.js";
import { getVocabularyIdForDevice } from "../cognitive/vocabulary-sync.js";
import { processEntry } from "./process.js";
import { matchVoiceCommand } from "./voice-commands.js";
import { isClientIdUniqueViolation } from "../lib/client-id.js";


const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ASR_UPLOAD_SCRIPT = join(__dirname, "../../scripts/asr_transcribe.py");
const ASR_REALTIME_SCRIPT = join(__dirname, "../../scripts/asr_realtime.py");
const PYTHON = process.platform === "win32" ? "python" : "python3";

// 音频临时文件目录
const ASR_TMP_DIR = process.env.CACHE_DIR
  ? join(process.env.CACHE_DIR, "tmp", "asr")
  : join(process.cwd(), ".cache", "tmp", "asr");
mkdirSync(ASR_TMP_DIR, { recursive: true });

// 启动时清理孤立的临时文件
try {
  for (const f of readdirSync(ASR_TMP_DIR)) {
    if (f.endsWith(".pcm")) {
      try { unlinkSync(join(ASR_TMP_DIR, f)); } catch {}
    }
  }
} catch {}

// 最大录音时长 120 秒，16kHz 16bit mono = 32000 bytes/sec
const MAX_AUDIO_BYTES = 120 * 32000;

export type ASRMode = "realtime" | "upload";

interface ASRSession {
  userId: string;
  ownerWs: WsWebSocket;
  mode: ASRMode;
  pythonProcess: ChildProcess | null;
  taskId: string;
  sentences: Array<{ text: string; sentenceId: number; begin_time?: number; end_time?: number }>;
  partialText: string;
  locationText?: string;
  notebook?: string;
  /**
   * fix-recording-display-latency：前端幂等键（= 本地 capture 的 localId）。
   * 建单时作为 record.client_id 写入，与 HTTP 推送共享 (user_id, client_id) 唯一约束。
   */
  clientId?: string;
  // 磁盘音频存储（替代原来的内存 Buffer[]）
  audioFile: string;
  audioStream: WriteStream;
  audioBytes: number;
  audioChunkCount: number;
  // 仅 realtime 模式：Python 未就绪时的临时缓冲（就绪后清空）
  preFlushBuffer: Buffer[];
  saveAudio: boolean;
  transcriptOnly: boolean;
  startTime: number;
  forceCommand?: boolean;
  sourceContext?: "todo" | "timeline" | "chat" | "review";
}

const sessions = new Map<string, ASRSession>();

/**
 * Start ASR session.
 * - realtime: spawn Python realtime ASR subprocess for streaming recognition.
 * - upload: just accumulate PCM chunks; transcribe when recording stops.
 */
export async function startASR(
  clientWs: WsWebSocket,
  userId: string,
  locationText?: string,
  mode: ASRMode = "realtime",
  notebook?: string,
  _userId2?: string,
  sourceContext?: "todo" | "timeline" | "chat" | "review",
  saveAudio?: boolean,
  clientId?: string,
): Promise<void> {
  const asrT0 = Date.now();
  const apiKey = process.env.DASHSCOPE_API_KEY;
  if (!apiKey) throw new Error("Missing DASHSCOPE_API_KEY");

  // Cancel 已有 ASR session（防止多设备并发覆盖导致资源泄漏）
  const existingSession = sessions.get(userId);
  if (existingSession) {
    if (existingSession.pythonProcess) {
      console.log(`[asr] Killing existing Python process (PID: ${existingSession.pythonProcess.pid}) for user ${userId}`);
      existingSession.pythonProcess.kill('SIGKILL');
    }
    cleanupSessionFiles(existingSession);
    sessions.delete(userId);
    console.warn(`[asr] Replaced existing ASR session for user ${userId}`);
  }

  const taskId = randomUUID();
  const audioFile = join(ASR_TMP_DIR, `${taskId}.pcm`);
  const audioStream = createWriteStream(audioFile);

  const session: ASRSession = {
    userId,
    ownerWs: clientWs,
    mode,
    pythonProcess: null,
    taskId,
    sentences: [],
    partialText: "",
    locationText,
    notebook,
    audioFile,
    audioStream,
    audioBytes: 0,
    audioChunkCount: 0,
    preFlushBuffer: [],
    saveAudio: false,
    transcriptOnly: saveAudio === false,
    startTime: Date.now(),
    sourceContext,
    clientId,
  };
  sessions.set(userId, session);
  console.log(`[asr][⏱ session-create] ${Date.now() - asrT0}ms`);

  if (mode === "upload") {
    // Upload mode: no subprocess, just accumulate chunks
    console.log(`[asr] Upload mode started for user ${userId}`);
    return;
  }

  // 查询用户的 DashScope 热词 ID（用户维度，跨设备共享）
  const tVocab = Date.now();
  const vocabularyId = await getVocabularyIdForDevice(userId);
  console.log(`[asr][⏱ vocabulary-query] ${Date.now() - tVocab}ms — buffered chunks during wait: ${session.preFlushBuffer.length}`);

  // Realtime mode: spawn Python streaming ASR process
  const spawnEnv: Record<string, string> = {
    ...process.env as Record<string, string>,
    DASHSCOPE_API_KEY: apiKey,
    ASR_MODEL: process.env.ASR_MODEL || "fun-asr-realtime",
    PYTHONIOENCODING: "utf-8",
  };
  if (vocabularyId) spawnEnv.ASR_VOCABULARY_ID = vocabularyId;

  const tSpawn = Date.now();
  const py = spawn(PYTHON, [ASR_REALTIME_SCRIPT], {
    env: spawnEnv,
    stdio: ["pipe", "pipe", "pipe"],
  });
  console.log(`[asr][⏱ python-spawn] ${Date.now() - tSpawn}ms — PID: ${py.pid}`);

  session.pythonProcess = py;

  // Flush pre-ready buffer to Python stdin
  const bufferedCount = session.preFlushBuffer.length;
  const bufferedBytes = session.preFlushBuffer.reduce((sum, c) => sum + c.length, 0);
  if (bufferedCount > 0) {
    console.log(`[asr][⏱ flush] ${bufferedCount} chunks (${bufferedBytes} bytes = ${(bufferedBytes / 32000).toFixed(1)}s audio) → Python stdin`);
    for (const buffered of session.preFlushBuffer) {
      try {
        py.stdin.write(buffered);
      } catch {
        break;
      }
    }
    session.preFlushBuffer = []; // 释放内存
  }
  console.log(`[asr][⏱ startASR-total] ${Date.now() - asrT0}ms — Python launched, waiting for "started" event`);

  // Read JSON lines from Python stdout
  const rl = createInterface({ input: py.stdout });
  rl.on("line", (line) => {
    try {
      const event = JSON.parse(line);
      handleRealtimeEvent(clientWs, userId, taskId, event);
    } catch (err) {
      console.error("[asr] Failed to parse Python event:", line, err);
    }
  });

  py.stderr.on("data", (data: Buffer) => {
    console.error(`[asr] Python stderr (PID: ${py.pid}): ${data.toString().trim()}`);
  });

  py.on("error", (err) => {
    const sess = sessions.get(userId);
    if (!sess || sess.taskId !== taskId || sess.pythonProcess !== py) return;
    console.error(`[asr] Python process error (PID: ${py.pid}):`, err);
    sendToClient(clientWs, {
      type: "asr.error",
      payload: { message: "ASR process error" },
    });
    sessions.delete(userId);
  });

  py.on("close", (code) => {
    console.log(`[asr] Python realtime process (PID: ${py.pid}) exited with code ${code} for user ${userId}`);
    const sess = sessions.get(userId);
    
    // Only finish if this is still the active session AND it hasn't been replaced
    if (sess && sess.taskId === taskId && sess.pythonProcess === py) {
      finishRealtimeASR(clientWs, userId, taskId).catch((err) => {
        console.error("[asr] Finish error:", err);
      });
    } else {
        console.log(`[asr] Python process (PID: ${py.pid}) close event ignored (session replaced or mismatched)`);
    }
  });

  console.log(`[asr] Realtime mode started (Python SDK) for user ${userId}`);
}

/**
 * Handle a JSON event from the Python realtime ASR process.
 */
function handleRealtimeEvent(
  clientWs: WsWebSocket,
  userId: string,
  taskId: string,
  event: any,
): void {
  const session = sessions.get(userId);
  if (!session || session.taskId !== taskId || session.ownerWs !== clientWs) return;

  switch (event.type) {
    case "started": {
      const elapsed = Date.now() - session.startTime;
      console.log(`[asr][⏱ python-ready] ${elapsed}ms since asr.start — Python ASR ready to receive audio`);
      console.log(`[asr][⏱ chunks-status] ${session.audioChunkCount} chunks (${session.audioBytes} bytes = ${(session.audioBytes / 32000).toFixed(1)}s audio) accumulated so far`);
      break;
    }

    case "sentence": {
      const sid = event.sentence_id ?? 0;
      if (session.sentences.length === 0) {
        console.log(`[asr][⏱ first-sentence] ${Date.now() - session.startTime}ms — "${event.text?.slice(0, 40)}" begin_time=${event.begin_time}ms`);
      }
      const existing = session.sentences.find((s) => s.sentenceId === sid);
      if (existing) {
        existing.text = event.text;
        existing.begin_time = event.begin_time;
        existing.end_time = event.end_time;
      } else {
        session.sentences.push({
          text: event.text,
          sentenceId: sid,
          begin_time: event.begin_time,
          end_time: event.end_time,
        });

        sendToClient(clientWs, {
          type: "asr.sentence",
          payload: {
            text: event.text,
            sentenceId: sid,
            begin_time: event.begin_time,
            end_time: event.end_time,
          },
        });
      }
      break;
    }

    case "partial":
      if (!session.partialText && event.text) {
        console.log(`[asr][⏱ first-partial] ${Date.now() - session.startTime}ms — "${(event.text ?? "").slice(0, 40)}"`);
      }
      session.partialText = event.text ?? "";
      sendToClient(clientWs, {
        type: "asr.partial",
        payload: {
          text: event.text ?? "",
          sentenceId: event.sentence_id ?? 0,
        },
      });
      break;

    case "error":
      console.error(`[asr] Python ASR error: ${event.message}`);
      sendToClient(clientWs, {
        type: "asr.error",
        payload: { message: event.message },
      });
      break;

    case "complete":
      console.log(`[asr] Python ASR complete for user ${userId}`);
      finishRealtimeASR(clientWs, userId, taskId).catch((err) => {
        console.error("[asr] Finish error:", err);
      });
      break;
  }
}

/**
 * Forward binary PCM audio chunk.
 * - realtime: writes to Python subprocess stdin
 * - upload: accumulates in memory
 */
export function sendAudioChunk(userId: string, chunk: Buffer, sourceWs?: WsWebSocket): void {
  const session = sessions.get(userId);
  if (!session) return;
  if (sourceWs && session.ownerWs !== sourceWs) return;

  // 录音时长限制
  if (session.audioBytes >= MAX_AUDIO_BYTES) {
    if (session.audioBytes - chunk.length < MAX_AUDIO_BYTES) {
      console.log(`[asr] Max audio duration reached (120s) for user ${userId}, auto-stopping`);
      stopASR(session.ownerWs, userId, session.saveAudio, session.forceCommand).catch(console.error);
    }
    return;
  }

  // Debug: log first few chunks with timing
  const chunkIdx = session.audioChunkCount;
  const sinceStart = Date.now() - session.startTime;
  if (chunkIdx < 10 || chunkIdx % 50 === 0) {
    const pyReady = session.pythonProcess?.stdin?.writable ? "→py" : "→buf";
    console.log(`[asr] chunk#${chunkIdx} +${sinceStart}ms ${chunk.length}B ${pyReady}`);
  }

  // 写入磁盘临时文件（替代内存 Buffer[]）
  session.audioStream.write(chunk);
  session.audioBytes += chunk.length;
  session.audioChunkCount++;

  if (session.mode === "upload") {
    return; // upload 模式只写磁盘，结束后统一读取
  }

  // Realtime 模式：转发到 Python stdin
  if (session.pythonProcess?.stdin?.writable) {
    try {
      session.pythonProcess.stdin.write(chunk, (err) => {
        if (err) {
          console.error(`[asr] Write error to Python (PID: ${session.pythonProcess?.pid}):`, err);
        }
      });
    } catch (err) {
      console.error(`[asr] Write exception to Python (PID: ${session.pythonProcess?.pid}):`, err);
    }
  } else {
    // Python 未就绪，暂存到内存缓冲（就绪后 flush 并清空）
    session.preFlushBuffer.push(Buffer.from(chunk));
  }
}

/**
 * Stop ASR session.
 * - realtime: close Python subprocess stdin (signals EOF → stop)
 * - upload: transcribe accumulated audio via Python subprocess
 */
export async function stopASR(
  clientWs: WsWebSocket,
  userId: string,
  saveAudio?: boolean,
  forceCommand?: boolean,
): Promise<void> {
  const session = sessions.get(userId);
  if (!session) return;
  if (session.ownerWs !== clientWs) return;

  const totalDuration = Date.now() - session.startTime;
  console.log(`[asr][⏱ stop] ${totalDuration}ms — ${session.audioChunkCount} chunks, ${session.audioBytes} bytes (${(session.audioBytes / 32000).toFixed(1)}s audio)`);

  // 关闭磁盘写入流，等待 flush 完成
  await new Promise<void>((resolve) => {
    session.audioStream.end(() => resolve());
  });

  if (saveAudio) session.saveAudio = true;
  if (forceCommand) session.forceCommand = true;

  if (session.mode === "upload") {
    finishUploadASR(clientWs, userId, session.taskId).catch((err) => {
      console.error("[asr] Upload finish error:", err);
      sendToClient(clientWs, {
        type: "asr.error",
        payload: { message: `识别失败: ${err.message}` },
      });
      sessions.delete(userId);
    });
    return;
  }

  // Realtime mode: close stdin to signal Python process to stop
  if (session.pythonProcess?.stdin?.writable) {
    session.pythonProcess.stdin.end();
  }
  // The "complete" event and process close will trigger finishRealtimeASR
}

/**
 * Internal: called when Python ASR sends "complete" event or process exits (realtime mode).
 */
async function finishRealtimeASR(
  clientWs: WsWebSocket,
  userId: string,
  expectedTaskId: string,
): Promise<void> {
  const session = sessions.get(userId);
  // Remove "session.ownerWs !== clientWs" check for internal cleanup
  if (!session || session.taskId !== expectedTaskId) return;

  // Prevent double-finish
  sessions.delete(userId);

  // Combine all confirmed sentences
  const transcript = session.sentences.map((s) => s.text).join("");

  if (!transcript.trim()) {
    sendToClient(clientWs, {
      type: "asr.done",
      payload: { transcript: "", recordId: "", duration: 0 },
    });
    cleanupSessionFiles(session);
    return;
  }

  // Check if the transcript matches a voice command
  const voiceCmd = matchVoiceCommand(transcript);
  if (voiceCmd) {
    console.log(`[asr] Voice command detected: /${voiceCmd.command}`);
    sendToClient(clientWs, {
      type: "command.detected",
      payload: { command: voiceCmd.command, args: voiceCmd.args },
    });
    cleanupSessionFiles(session);
    return;
  }

  // transcript-only 模式：只返回文本，不创建 record / 不触发 AI 处理
  if (session.transcriptOnly) {
    const lastSentence = session.sentences[session.sentences.length - 1];
    const durationMs = lastSentence?.end_time ?? 0;
    sendToClient(clientWs, {
      type: "asr.done",
      payload: { transcript, recordId: "", duration: Math.round(durationMs / 1000) },
    });
    cleanupSessionFiles(session);
    return;
  }

  // 指令模式：不创建 record，不存音频，只执行 processEntry Layer 2
  if (session.forceCommand) {
    sendToClient(clientWs, {
      type: "asr.done",
      payload: { transcript, recordId: "", duration: 0 },
    });
    cleanupSessionFiles(session);

    processEntry({
      text: transcript,
      deviceId: session.userId,
      userId: session.userId,
      notebook: session.notebook,
      forceCommand: true,
      sourceContext: session.sourceContext,
    })
      .then((result) => {
        sendToClient(clientWs, { type: "process.result", payload: result });
      })
      .catch((err) => {
        console.error("[asr] forceCommand process error:", err);
        sendToClient(clientWs, { type: "error", payload: { message: err.message } });
      });
    return;
  }

  // Calculate duration from last sentence end_time
  const lastSentence = session.sentences[session.sentences.length - 1];
  const durationMs = lastSentence?.end_time ?? 0;
  const durationSeconds = Math.round(durationMs / 1000);

  await createRecordAndProcess(clientWs, session, transcript, durationSeconds);
}

/**
 * Internal: called when recording stops in upload mode.
 * Converts PCM to WAV, calls Python SDK for transcription.
 */
async function finishUploadASR(
  clientWs: WsWebSocket,
  userId: string,
  expectedTaskId: string,
): Promise<void> {
  const session = sessions.get(userId);
  if (!session || session.taskId !== expectedTaskId || session.ownerWs !== clientWs) return;

  const durationSeconds = Math.round((Date.now() - session.startTime) / 1000);

  if (session.audioBytes === 0) {
    sendToClient(clientWs, {
      type: "asr.done",
      payload: { transcript: "", recordId: "", duration: 0 },
    });
    cleanupSessionFiles(session);
    sessions.delete(userId);
    return;
  }

  // Notify client that transcription is in progress
  sendToClient(clientWs, {
    type: "asr.partial",
    payload: { text: "正在识别录音...", sentenceId: 0 },
  });

  // 从磁盘读取 PCM 数据并转换为 WAV
  const pcmData = readFileSync(session.audioFile);
  const wavBuffer = pcmToWavFromBuffer(pcmData);

  console.log(`[asr] Upload mode: transcribing ${wavBuffer.length} bytes WAV for user ${userId}`);

  // Transcribe via Python SDK
  // 查询用户的 DashScope 热词 ID（用户维度，跨设备共享）
  const uploadVocabId = await getVocabularyIdForDevice(session.userId);

  const transcript = await transcribeAudioFile(wavBuffer, uploadVocabId);

  if (!transcript.trim()) {
    sendToClient(clientWs, {
      type: "asr.done",
      payload: { transcript: "", recordId: "", duration: 0 },
    });
    sessions.delete(userId);
    return;
  }

  // transcript-only 模式
  if (session.transcriptOnly) {
    sendToClient(clientWs, {
      type: "asr.done",
      payload: { transcript, recordId: "", duration: durationSeconds },
    });
    cleanupSessionFiles(session);
    sessions.delete(userId);
    return;
  }

  // 指令模式：不创建 record，只执行 processEntry Layer 2
  if (session.forceCommand) {
    sendToClient(clientWs, {
      type: "asr.done",
      payload: { transcript, recordId: "", duration: durationSeconds },
    });
    cleanupSessionFiles(session);
    sessions.delete(userId);

    processEntry({
      text: transcript,
      deviceId: session.userId,
      userId: session.userId,
      notebook: session.notebook,
      forceCommand: true,
      sourceContext: session.sourceContext,
    })
      .then((result) => {
        sendToClient(clientWs, { type: "process.result", payload: result });
      })
      .catch((err) => {
        console.error("[asr] forceCommand process error:", err);
        sendToClient(clientWs, { type: "error", payload: { message: err.message } });
      });
    return;
  }

  // Check for voice commands
  const voiceCmd = matchVoiceCommand(transcript);
  if (voiceCmd) {
    console.log(`[asr] Voice command detected: /${voiceCmd.command}`);
    sendToClient(clientWs, {
      type: "command.detected",
      payload: { command: voiceCmd.command, args: voiceCmd.args },
    });
    cleanupSessionFiles(session);
    sessions.delete(userId);
    return;
  }

  await createRecordAndProcess(clientWs, session, transcript, durationSeconds);

  sessions.delete(userId);
}

/**
 * Shared logic: create record + transcript, trigger AI processing.
 *
 * fix-recording-display-latency 场景 1.3（client_id 幂等）：
 *   - session.clientId 存在时以 client_id 建单，与 HTTP 推送共享
 *     (user_id, client_id) 唯一约束；
 *   - 撞 23505 说明 HTTP 推送已先建单 → findByClientId 回退：
 *       · 已有 record 为 pending_retry → WS 侧接管（写 transcript +
 *         置 processing + 照常 OSS/processEntry）；
 *       · 否则（processing/completed）→ 只回 asr.done 携带已有 recordId。
 */
export async function createRecordAndProcess(
  clientWs: WsWebSocket,
  session: ASRSession,
  transcript: string,
  durationSeconds: number,
): Promise<void> {
  // 根据 sourceContext 决定 record source 类型
  // Layer 1 (todo 页面) 和 Layer 2 (上滑指令) 创建隐藏 record
  const recordSource = session.sourceContext === "todo"
    ? "todo_voice"
    : session.forceCommand
      ? "command_voice"
      : "voice";

  const createFields = {
    user_id: session.userId,
    status: "processing",
    source: recordSource,
    duration_seconds: durationSeconds,
    location_text: session.locationText,
    notebook: session.notebook,
    ...(session.clientId ? { client_id: session.clientId } : {}),
  };

  let recordId: string;
  /** 竞态回退命中已在处理的 record 时置 false：不重复写 transcript / 触发 processEntry */
  let shouldProcess = true;

  try {
    const record = await recordRepo.create(createFields);
    recordId = record.id;
    await transcriptRepo.create({
      record_id: recordId,
      text: transcript,
      language: "zh",
    });
  } catch (err) {
    // 仅 client_id 唯一约束冲突才走幂等回退，其余错误原样抛出
    if (!session.clientId || !isClientIdUniqueViolation(err)) throw err;
    const existing = await recordRepo.findByClientId(session.userId, session.clientId);
    if (!existing) throw err;
    recordId = existing.id;
    if (existing.status === "pending_retry") {
      // HTTP 推送先建单但尚未转写 → WS 侧接管
      console.log(`[asr] client_id race: takeover pending_retry record ${recordId}`);
      await recordRepo.updateFields(recordId, { status: "processing" });
      await transcriptRepo.create({
        record_id: recordId,
        text: transcript,
        language: "zh",
      });
    } else {
      // 已在处理/已完成 → 只回 asr.done
      console.log(`[asr] client_id race: record ${recordId} already ${existing.status}, reply asr.done only`);
      shouldProcess = false;
    }
  }

  sendToClient(clientWs, {
    type: "asr.done",
    payload: {
      transcript,
      recordId,
      duration: durationSeconds,
    },
  });

  if (shouldProcess) {
    // Save audio to OSS and update record with the URL
    if (session.audioBytes > 0) {
      try {
        const { uploadPCM, isOssConfigured } = await import("../storage/oss.js");
        if (isOssConfigured()) {
          // 从磁盘读取 PCM 数据，分块传入 uploadPCM
          const pcmData = readFileSync(session.audioFile);
          const audioUrl = await uploadPCM(session.userId, [pcmData]);
          await recordRepo.updateFields(recordId, { audio_path: audioUrl });
        }
      } catch (err) {
        console.error("[asr] OSS audio upload failed:", err);
      }
      // 上传完成后清理临时文件
      cleanupSessionFiles(session);
    }

    // Trigger AI processing in background
    processEntry({
      text: transcript,
      deviceId: session.userId,
      userId: session.userId,
      recordId,
      notebook: session.notebook,
      forceCommand: session.forceCommand,
      sourceContext: session.sourceContext,
    })
      .then(async (result) => {
        console.log(`[asr] Process result for ${recordId}: ${JSON.stringify(result)}`);
        sendToClient(clientWs, {
          type: "process.result",
          payload: result,
        });

      })
      .catch((err) => {
        console.error("[asr] Process error:", err);
        sendToClient(clientWs, {
          type: "error",
          payload: { message: `AI processing failed: ${err.message}` },
        });
      });
  } else if (session.audioBytes > 0) {
    // 跳过接管时仍清理临时文件
    cleanupSessionFiles(session);
  }
}

/**
 * 清理 ASR session 的临时文件
 */
function cleanupSessionFiles(session: ASRSession): void {
  try {
    if (!session.audioStream.destroyed) session.audioStream.destroy();
    unlinkSync(session.audioFile);
  } catch {}
}

/**
 * Convert PCM buffer to a WAV buffer.
 */
function pcmToWavFromBuffer(pcmData: Buffer): Buffer {
  const header = Buffer.alloc(44);

  const sampleRate = 16000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);

  // RIFF header
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write("WAVE", 8);

  // fmt sub-chunk
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // sub-chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);

  // data sub-chunk
  header.write("data", 36);
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]);
}

/**
 * Transcribe a WAV audio buffer via Python DashScope SDK subprocess.
 * Pipes WAV data to stdin, reads JSON result from stdout.
 *
 * fix-processing-stuck 场景 1.1：Python 进程挂起（网络停滞/机器休眠）时
 * Promise 永不 settle → record 永远卡在 processing。
 * 默认 120s 超时（env ASR_TRANSCRIBE_TIMEOUT_MS 可调），超时 kill 子进程并 reject，
 * 由 retry-audio 的 catch 把 status 回滚为 pending_retry。
 */
/** 默认 ASR 文件识别超时：120 秒 */
const DEFAULT_ASR_TRANSCRIBE_TIMEOUT_MS = 120_000;

function getAsrTranscribeTimeoutMs(): number {
  const env = Number(process.env.ASR_TRANSCRIBE_TIMEOUT_MS);
  return Number.isFinite(env) && env > 0 ? env : DEFAULT_ASR_TRANSCRIBE_TIMEOUT_MS;
}

export async function transcribeAudioFile(wavBuffer: Buffer, vocabularyId?: string): Promise<string> {
  const apiKey = process.env.DASHSCOPE_API_KEY;
  if (!apiKey) throw new Error("Missing DASHSCOPE_API_KEY");

  return new Promise((resolve, reject) => {
    const uploadEnv: Record<string, string> = {
      ...process.env as Record<string, string>,
      DASHSCOPE_API_KEY: apiKey,
      ASR_MODEL: process.env.ASR_MODEL || "fun-asr-realtime",
      PYTHONIOENCODING: "utf-8",
    };
    if (vocabularyId) uploadEnv.ASR_VOCABULARY_ID = vocabularyId;

    const py = spawn(PYTHON, [ASR_UPLOAD_SCRIPT], {
      env: uploadEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    // settled 标志：超时 kill 后 python 的 close 事件仍会触发，
    // 已 settle 的 Promise 二次回调必须无害（不再 reject/resolve/clearTimeout）
    let settled = false;
    const timeoutMs = getAsrTranscribeTimeoutMs();
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      console.error(`[asr] transcribe timeout after ${timeoutMs}ms, killing python process`);
      try { py.kill("SIGKILL"); } catch {}
      reject(new Error("ASR transcribe timeout"));
    }, timeoutMs);

    py.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    py.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    py.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Failed to spawn Python ASR process: ${err.message}`));
    });

    py.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString("utf-8").trim();
      const stderr = Buffer.concat(stderrChunks).toString("utf-8").trim();

      if (stderr) {
        console.error(`[asr] Python stderr: ${stderr}`);
      }

      if (code !== 0) {
        reject(new Error(`Python ASR exited with code ${code}: ${stdout || stderr}`));
        return;
      }

      try {
        const result = JSON.parse(stdout);
        if (result.error) {
          reject(new Error(`Python ASR error: ${result.error}`));
          return;
        }
        resolve(result.text ?? "");
      } catch {
        reject(new Error(`Failed to parse Python ASR output: ${stdout}`));
      }
    });

    // Pipe WAV data to Python stdin
    py.stdin.write(wavBuffer);
    py.stdin.end();
  });
}

/**
 * Cancel ASR session.
 */
export function cancelASR(userId: string, clientWs?: WsWebSocket): void {
  const session = sessions.get(userId);
  if (!session) return;
  if (clientWs && session.ownerWs !== clientWs) return;

  if (session.pythonProcess) {
    console.log(`[asr] Cancelling session, killing Python process (PID: ${session.pythonProcess.pid})`);
    session.pythonProcess.kill('SIGKILL');
  }
  cleanupSessionFiles(session);
  sessions.delete(userId);
  console.log(`[asr] Session cancelled for user ${userId}`);
}

function sendToClient(ws: WsWebSocket, msg: any): void {
  if (ws.readyState === WsWebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

/**
 * Check if a session exists for the given user.
 */
export function hasASRSession(userId: string): boolean {
  return sessions.has(userId);
}
