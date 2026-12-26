"use client";

/**
 * 已知限制（待后续 Phase 处理）：
 * - m6 UI 感知 gap：Phase 6（时间线本地合并）未交付前，用户会看到"已记录" toast
 *   但时间线中暂无该条目（时间线仍只读服务端 records）。等 Phase 6 落地。
 * - m3 游客模式：userId=null 的 captures pushCapture 会被 gateway 401；
 *   这是 Phase 8（游客归属）的工作。
 */

import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { Mic, X, Command, Lock, Send, Sparkles, Check, AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";
import { usePCMRecorder } from "@/features/recording/hooks/use-pcm-recorder";
import { useFabGestures } from "@/features/recording/hooks/use-fab-gestures";
import {
  getGatewayClient,
  type GatewayResponse,
} from "@/features/chat/lib/gateway-client";
import { emit } from "@/features/recording/lib/events";
import { getSettings } from "@/shared/lib/local-config";
import { TextBottomSheet } from "./text-bottom-sheet";
import { RecordingImmersive } from "./recording-immersive";
import type { CommandContext } from "@/features/commands/lib/registry";
import { fabNotify, onFabNotify, type FabNotification } from "@/shared/lib/fab-notify";
import { startAiPipeline, renewAiPipeline, endAiPipeline } from "@/shared/lib/ai-processing";
import { markCompleted, getAudioByRecordId } from "@/features/recording/lib/audio-cache";
import { AudioSession } from "@/shared/lib/audio-session";
import { saveFabCapture, decideFinishDispatch, shouldAcceptAsrDone } from "@/features/recording/lib/fab-capture";
import { createAsrTimeoutMachine, type AsrTimeoutMachine } from "@/features/recording/lib/asr-timeout";
import { createAsrSentences } from "@/features/recording/lib/asr-sentences";
import { getOrCreateGuestBatchId } from "@/shared/lib/guest-session";
import { getCurrentUser } from "@/shared/lib/auth";
import { canProcessCaptureInCloud, readCaptureCloudChoice } from "@/shared/lib/capture-cloud-choice";
import type { CaptureRecord, CaptureSource } from "@/shared/lib/capture-store";
import { captureStore } from "@/shared/lib/capture-store";

function formatDuration(s: number) {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m.toString().padStart(2, "0")}:${sec.toString().padStart(2, "0")}`;
}

function getRecordingScope() {
  const userId = getCurrentUser()?.id ?? null;
  return {
    userId,
    guestBatchId: userId ? null : getOrCreateGuestBatchId(),
    cloudGrant: readCaptureCloudChoice(userId)?.grant ?? null,
  };
}

const WITTY_PROCESSING = [
  "正在向宇宙发送电波…",
  "正在翻译你的脑电波…",
  "让我想想你说了啥…",
  "收到！正在解码中…",
  "正在和云端的小伙伴商量…",
];

interface FABProps {
  onStartReview?: (dateRange: { start: string; end: string }) => void;
  onCommandDetected?: (command: string, args?: string[]) => void;
  onOpenCommandChat?: (initialText: string) => void;
  onOpenSkillChat?: (skillName: string) => void;
  commandContext?: Partial<CommandContext>;
  activeNotebook?: string | null;
  sourceContext?: "todo" | "timeline" | "chat" | "review";
  /** 录音状态变化回调（recording/locked 时为 true） */
  onRecordingChange?: (isRecording: boolean) => void;
  /** 控制 FAB 可见性 — 弹窗打开时隐藏 */
  visible?: boolean;
}

export function FAB({
  onStartReview,
  onCommandDetected,
  onOpenCommandChat,
  onOpenSkillChat,
  commandContext,
  activeNotebook,
  sourceContext = "timeline",
  onRecordingChange,
  visible = true,
}: FABProps) {
  const [showTextSheet, setShowTextSheet] = useState(false);
  const [recordingConsentCapture, setRecordingConsentCapture] = useState<CaptureRecord | null>(null);
  const [displayDuration, setDisplayDuration] = useState(0);
  const [waveHeights, setWaveHeights] = useState<number[]>(Array(32).fill(8));
  const [confirmedText, setConfirmedText] = useState("");
  const [partialText, setPartialText] = useState("");
  const [asrSentences] = useState(createAsrSentences);
  const clearAsrPreview = useCallback(() => {
    asrSentences.clear();
    setConfirmedText("");
    setPartialText("");
  }, [asrSentences]);
  const [lockedPaused, setLockedPaused] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [wittyText, setWittyText] = useState("");
  const [capsuleNotify, setCapsuleNotify] = useState<FabNotification | null>(null);
  const capsuleTimerRef = useRef<NodeJS.Timeout | null>(null);
  const pipelineIdRef = useRef<string | null>(null);

  const recorder = usePCMRecorder();
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const waveRef = useRef<NodeJS.Timeout | null>(null);
  const resetRef = useRef<() => void>(() => {});
  const volumeRef = useRef(0);
  const pausedRef = useRef(false);
  const commandReleaseRef = useRef(false);

  const preBufferRef = useRef<ArrayBuffer[]>([]);
  const fullBufferRef = useRef<ArrayBuffer[]>([]); // 累积完整录音（本地缓存用）
  const cacheIdRef = useRef<string | null>(null);   // 当前录音的 IndexedDB 缓存 ID
  // §7.3: asr.stop 发出后两级超时降级状态机（命令模式专用）
  const asrTimeoutRef = useRef<AsrTimeoutMachine | null>(null);
  // 当前等待 asr.done 的会话是否为命令模式（决定降级 toast 文案）
  const awaitingCommandModeRef = useRef(false);
  const streamingRef = useRef(false);
  const preCaptureAbortRef = useRef(false);
  const preCaptureDelayRef = useRef<NodeJS.Timeout | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const pendingMicFallbackRef = useRef(false);
  const activeNotebookRef = useRef(activeNotebook);
  activeNotebookRef.current = activeNotebook;
  const sourceContextRef = useRef(sourceContext);
  sourceContextRef.current = sourceContext;
  const gwClientRef = useRef<ReturnType<typeof getGatewayClient> | null>(null);
  const audioActivatedRef = useRef(false);
  // 取消时立即关门，正常结束时在 recorder 排空后关门。
  const recordingClosedRef = useRef(false);
  const drainingRef = useRef<Promise<number> | null>(null);
  const recordingScopeRef = useRef<ReturnType<typeof getRecordingScope> | null>(null);
  const preCaptureErrorRef = useRef(false);
  // M3：当前录音会话 id。用于过滤 asr.done 的跨录音错关联。
  const activeSessionIdRef = useRef<string | null>(null);
  // M4：最近一次 capture 的 localId（供 asr.done 标记同步）。
  const lastCaptureLocalIdRef = useRef<string | null>(null);

  const startTimers = useCallback(() => {
    setDisplayDuration(0);

    timerRef.current = setInterval(() => {
      if (!pausedRef.current) {
        setDisplayDuration((d) => d + 1);
      }
    }, 1000);

    waveRef.current = setInterval(() => {
      const vol = pausedRef.current ? 0 : volumeRef.current;
      setWaveHeights(
        Array(32)
          .fill(0)
          .map(() => {
            const noise = Math.random() * 0.5 + 0.5;
            return Math.max(4, vol * 60 * noise + 6);
          }),
      );
    }, 80);
  }, []);

  const stopTimers = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (waveRef.current) clearInterval(waveRef.current);
    timerRef.current = null;
    waveRef.current = null;
    volumeRef.current = 0;
    setWaveHeights(Array(32).fill(8));
  }, []);

  // ─── 音频会话管理: 录音时打断系统音频，结束后恢复 ───
  const activateAudioSession = useCallback(async () => {
    try {
      await Promise.race([
        AudioSession.activate(),
        new Promise<void>((resolve) => setTimeout(resolve, 500)),
      ]);
      audioActivatedRef.current = true;
    } catch { /* 静默 */ }
  }, []);

  const deactivateAudioSession = useCallback(async () => {
    if (!audioActivatedRef.current) return;
    audioActivatedRef.current = false;
    try { await AudioSession.deactivate(); } catch { /* 静默 */ }
  }, []);

  // §7.3: 初始化 ASR 超时状态机（command mode 专用两级降级）
  useEffect(() => {
    asrTimeoutRef.current = createAsrTimeoutMachine({
      onTimeout: () => {
        // 命令 / 普通模式文案差异
        const isCommand = awaitingCommandModeRef.current;
        fabNotify.info(
          isCommand
            ? "指令已保存，将在联网后执行"
            : "录音已保存，转写将在联网后自动完成",
        );
        // 复位 UI：让 FAB 立即回到可用状态
        commandReleaseRef.current = false;
        awaitingCommandModeRef.current = false;
        setProcessing(false);
        setWittyText("");
        clearAsrPreview();
        resetRef.current();
      },
    });
    return () => {
      asrTimeoutRef.current?.reset();
      asrTimeoutRef.current = null;
    };
  }, [clearAsrPreview]);

  // 监听全局 fabNotify 事件，显示胶囊通知
  useEffect(() => {
    return onFabNotify((n) => {
      if (capsuleTimerRef.current) clearTimeout(capsuleTimerRef.current);
      setCapsuleNotify(n);
      capsuleTimerRef.current = setTimeout(() => {
        setCapsuleNotify(null);
        capsuleTimerRef.current = null;
      }, n.duration ?? 2000);
    });
  }, []);

  // 已有服务端 record 的旧缓存仍可从日记重试；无归属的缓存留在本机。
  useEffect(() => {
    import("@/features/recording/lib/audio-cache").then(async ({ checkCacheSize }) => {
      try {
        const overSize = await checkCacheSize();
        if (overSize) {
          fabNotify.info("本地录音缓存较多，可在日记菜单中清理");
        }
      } catch { /* IndexedDB 不可用 */ }
    });
  }, []);

  useEffect(() => {
    const client = getGatewayClient();
    if (!client.connected) client.connect();

    const unsub = client.onMessage((msg: GatewayResponse) => {
      switch (msg.type) {
        case "asr.partial":
          if (!streamingRef.current && !awaitingCommandModeRef.current) break;
          // §7.3: 切到尾包超时窗口
          asrTimeoutRef.current?.notifyPartial();
          setPartialText(msg.payload.text);
          break;
        case "asr.sentence":
          if (!streamingRef.current && !awaitingCommandModeRef.current) break;
          setConfirmedText(asrSentences.append(msg.payload));
          setPartialText("");
          break;
        case "asr.done": {
          if (recordingScopeRef.current && !recordingScopeRef.current.cloudGrant) break;
          // M3：跨录音错关联防护（逻辑抽到 shouldAcceptAsrDone 便于单测）
          const payloadSessionId = (msg.payload as { sessionId?: string }).sessionId;
          if (!shouldAcceptAsrDone(payloadSessionId, activeSessionIdRef.current)) {
            break;
          }

          // §7.3: 询问超时机状态——若已降级则为 late arrival，仅更新本地不动 UI
          const lateRes = asrTimeoutRef.current?.notifyDone();
          const isLate = lateRes?.isLate === true;

          // legacy: 关联 recordId 到旧 audio-cache（仍在用的 pending_retry 记录依赖这个）
          if (msg.payload.recordId && cacheIdRef.current) {
            import("@/features/recording/lib/audio-cache").then(({ updateRecordId }) => {
              if (cacheIdRef.current) updateRecordId(cacheIdRef.current, msg.payload.recordId);
            }).catch(() => {});
          }

          // C1：asr.done 带 recordId 且本地有匹配 localId 的 capture → 标记 synced
          //   §7.3 迟到也允许回写本地（spec: "按 client_id 匹配 → 回写 transcript / serverId"）
          if (msg.payload.recordId && lastCaptureLocalIdRef.current) {
            const localId = lastCaptureLocalIdRef.current;
            captureStore
              .update(localId, { serverId: msg.payload.recordId, syncStatus: "synced" })
              .catch(() => { /* 不阻塞 UI；若 localId 已被删则静默丢弃 */ });
            lastCaptureLocalIdRef.current = null;
          }

          // §7.3: 迟到的 asr.done 不再触碰 UI，避免干扰已复位的 FAB / 新录音会话
          if (isLate) {
            awaitingCommandModeRef.current = false;
            break;
          }

          // C1：forceCommand 分发恢复——asr.done 是指令执行结果的权威来源
          if (commandReleaseRef.current) {
            commandReleaseRef.current = false;
            awaitingCommandModeRef.current = false;
            clearAsrPreview();
            resetRef.current();
            window.dispatchEvent(new CustomEvent("v2note:forceCommand", {
              detail: { transcript: (msg.payload.transcript || "").trim() },
            }));
            return;
          }
          awaitingCommandModeRef.current = false;
          // fix-recording-display-latency 场景 1.1：asr.done 被接受且带 recordId →
          // record 已由 WS 快车道创建，立即刷新时间线（不再等轮询/下次操作）
          if (msg.payload.recordId) {
            emit("recording:uploaded");
          }
          // 新链路：UI 已由 saveFabCapture 处理，不再在此 emit "已记录" 或启动 pipeline
          break;
        }
        case "asr.error": {
          if (!recordingScopeRef.current?.cloudGrant) break;
          // §7.3: 询问超时机状态——迟到的 error 不再弹 UI
          const lateErrRes = asrTimeoutRef.current?.notifyError();
          if (lateErrRes?.isLate === true) {
            awaitingCommandModeRef.current = false;
            break;
          }
          fabNotify.error(`识别错误: ${msg.payload.message}`);
          stopTimers();
          setDisplayDuration(0);
          clearAsrPreview();
          pausedRef.current = false;
          setLockedPaused(false);
          commandReleaseRef.current = false;
          awaitingCommandModeRef.current = false;
          setProcessing(false);
          setWittyText("");
          resetRef.current();
          if (pipelineIdRef.current) { endAiPipeline(pipelineIdRef.current); pipelineIdRef.current = null; }
          // 触发失败处理（保留本地缓存供重试）
          void handleRecordingFailure();
          break;
        }
        case "process.result":
          emit("recording:processed");
          if (msg.payload.client_id) break;
          // 标记本地缓存为已完成（不自动删除，由用户决定）
          if (cacheIdRef.current) {
            markCompleted(cacheIdRef.current).catch(() => {});
            cacheIdRef.current = null;
          }
          // 全局管道：续期（digest + todo 投影还在跑）
          if (pipelineIdRef.current) renewAiPipeline(pipelineIdRef.current);
          break;
        case "todo.created":
          emit("recording:processed");
          // 全局管道：终态
          if (pipelineIdRef.current) { endAiPipeline(pipelineIdRef.current); pipelineIdRef.current = null; }
          break;
        case "tool.done": {
          // 数据变更类工具执行完后，刷新前端列表
          const dataTools = new Set([
            "manage_wiki_page", "create_record", "update_record",
            "delete_record", "create_todo", "update_todo", "delete_todo",
            "create_goal", "update_goal", "update_user_info",
          ]);
          if (dataTools.has(msg.payload.toolName)) {
            emit("recording:processed");
          }
          break;
        }
        case "error":
          if (pipelineIdRef.current) fabNotify.error("整理失败");
          setProcessing(false);
          setWittyText("");
          if (pipelineIdRef.current) { endAiPipeline(pipelineIdRef.current); pipelineIdRef.current = null; }
          break;
        case "command.detected":
          onCommandDetected?.(msg.payload.command, msg.payload.args);
          break;
      }
    });

    return () => unsub();
  }, [asrSentences, clearAsrPreview, onCommandDetected, onOpenCommandChat, stopTimers]);

  const asrModeRef = useRef<"realtime" | "upload">("realtime");

  const showMicrophoneError = useCallback(() => {
    stopTimers();
    deactivateAudioSession();
    clearAsrPreview();
    if (pointerIdRef.current !== null) {
      // 输入面板在长按动作结束后打开，避免抬手生成的 click 被遮罩接收。
      pendingMicFallbackRef.current = true;
      return;
    }
    fabNotify.error("无法使用麦克风。可在系统设置中检查权限，或改用文字");
    resetRef.current();
    setShowTextSheet(true);
  }, [clearAsrPreview, deactivateAudioSession, stopTimers]);

  const completeMicrophonePress = (pointerId: number) => {
    if (pointerIdRef.current !== pointerId) return false;
    pointerIdRef.current = null;
    if (!pendingMicFallbackRef.current) return false;
    pendingMicFallbackRef.current = false;
    showMicrophoneError();
    return true;
  };

  const sendRecordingChunk = useCallback((chunk: ArrayBuffer) => {
    const scope = recordingScopeRef.current;
    if (scope?.userId && canProcessCaptureInCloud(scope.userId, scope.cloudGrant)) {
      try { gwClientRef.current?.sendCaptureNow(chunk, scope.userId); } catch { /* 本机继续录制 */ }
    }
  }, []);

  const startPreCapture = useCallback(async () => {
    if (drainingRef.current) await drainingRef.current.catch(() => {});
    if (pointerIdRef.current === null) return;
    preBufferRef.current = [];
    fullBufferRef.current = [];
    const captureId = crypto.randomUUID();
    cacheIdRef.current = captureId;
    streamingRef.current = false;
    preCaptureAbortRef.current = false;
    preCaptureErrorRef.current = false;
    gwClientRef.current = null;
    // C3：新一次录音开始 → 重新开门
    recordingClosedRef.current = false;

    try {
      // pre-capture 阶段即请求音频焦点，打断系统音频（fix-recording-audio-focus）
      await activateAudioSession();
      if (cacheIdRef.current !== captureId || preCaptureAbortRef.current || recordingClosedRef.current) return;

      await recorder.startRecording({
        onPCMData: (chunk) => {
          // C3：录音已取消或排空 → 丢弃剩余回调
          if (recordingClosedRef.current) return;
          if (pausedRef.current) return;

          // 始终累积到 fullBuffer（本地缓存用）
          fullBufferRef.current.push(chunk.slice(0));

          if (!streamingRef.current) {
            preBufferRef.current.push(chunk.slice(0));
          } else {
            sendRecordingChunk(chunk);
            const view = new Int16Array(chunk);
            let sum = 0;
            for (let i = 0; i < view.length; i++) {
              const v = view[i] / 32768;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / view.length);
            volumeRef.current = Math.min(1, rms * 5);
          }
        },
        onError: () => {
          preCaptureErrorRef.current = true;
          deactivateAudioSession();
          if (longPressTriggeredRef.current && !preCaptureAbortRef.current) showMicrophoneError();
        },
      });

      if (cacheIdRef.current === captureId && preCaptureAbortRef.current) {
        recorder.cancelRecording();
        preBufferRef.current = [];
      }
    } catch {
      // Mic permission denied — 释放已获取的音频焦点（fix-recording-audio-focus）
      deactivateAudioSession();
    }
  }, [recorder, sendRecordingChunk, showMicrophoneError, activateAudioSession, deactivateAudioSession]);

  const stopPreCapture = useCallback(() => {
    if (preCaptureDelayRef.current) {
      clearTimeout(preCaptureDelayRef.current);
      preCaptureDelayRef.current = null;
    }
    preCaptureAbortRef.current = true;
    if (recorder.isActive.current) {
      recorder.cancelRecording();
    }
    preBufferRef.current = [];
    streamingRef.current = false;
    gwClientRef.current = null;
    // 短按取消时释放音频焦点（fix-recording-audio-focus）
    deactivateAudioSession();
  }, [recorder]);

  const startRecording = useCallback(async () => {
    if (drainingRef.current) await drainingRef.current.catch(() => {});
    clearAsrPreview();
    const scope = recordingScopeRef.current ?? getRecordingScope();
    recordingScopeRef.current = scope;
    if (preCaptureErrorRef.current) {
      showMicrophoneError();
      return;
    }
    try {
      recordingClosedRef.current = false;
      if (!cacheIdRef.current) cacheIdRef.current = crypto.randomUUID();
      const captureId = cacheIdRef.current;
      // 激活音频会话，打断系统音频（500ms 超时）
      await activateAudioSession();
      if (cacheIdRef.current !== captureId || recordingClosedRef.current || drainingRef.current) return;

      pausedRef.current = false;
      setLockedPaused(false);
      commandReleaseRef.current = false;
      // M3：生成新的 sessionId 用于后续 asr.done 过滤
      //     复用 cacheIdRef 当前 uuid（若 pre-capture 已生成）；否则新建一个
      activeSessionIdRef.current = captureId;

      const settings = await getSettings();
      if (preCaptureErrorRef.current || cacheIdRef.current !== captureId || recordingClosedRef.current || drainingRef.current) return;
      const asrMode = settings.asrMode ?? "realtime";
      asrModeRef.current = asrMode;

      // fix-cold-resume-silent-loss §2.2: 不再 await waitForReady，录音立即启动
      // WS 连接只用于实时 partial text 预览（非必需）。即使 WS 未就绪，录音数据通过
      // fullBufferRef 本地累积，释放时由 saveFabCapture 直接落地到 captureStore。
      const cloudAllowed = scope.userId && canProcessCaptureInCloud(scope.userId, scope.cloudGrant);
      const client = cloudAllowed ? getGatewayClient() : null;
      if (client && !client.connected) {
        // 异步触发连接，不 await；失败也不报错（只是没有 partial text）
        try { client.connect(); } catch { /* best effort */ }
      }
      gwClientRef.current = client;

      // 若 WS 已 OPEN，发 asr.start 走实时预览；否则跳过（录音仍继续）
      try {
        if (client && scope.userId && canProcessCaptureInCloud(scope.userId, scope.cloudGrant)) {
          streamingRef.current = client.sendCaptureNow({
            type: "asr.start",
            // M3：附带 sessionId（gateway 若不回显也无害，但若回显则用于防错关联）
            payload: {
              mode: asrMode,
              notebook: activeNotebookRef.current ?? undefined,
              sourceContext: sourceContextRef.current,
              sessionId: activeSessionIdRef.current ?? undefined,
              // fix-recording-display-latency 场景 1.1：clientId 全链路幂等
              // （= 本地 capture 的 localId = HTTP 推送的 client_id）
              clientId: cacheIdRef.current ?? undefined,
            } as never,
          }, scope.userId);
          if (streamingRef.current) {
            for (const chunk of preBufferRef.current) sendRecordingChunk(chunk);
          }
        }
      } catch {
        // WS 相关错误全部吞掉，不阻塞录音
      }
      preBufferRef.current = [];

      if (!recorder.isActive.current) {
        await recorder.startRecording({
          onPCMData: (chunk) => {
            // C3：录音已关闭 → 丢弃尾帧
            if (recordingClosedRef.current) return;
            if (pausedRef.current) return;
            fullBufferRef.current.push(chunk.slice(0));
            // fix-cold-resume-silent-loss §2.2: 仅在 streamingRef 真正建立时才发送
            // WS 未连接时录音继续在本地累积，松手后由 saveFabCapture 直接落地
            if (streamingRef.current) sendRecordingChunk(chunk);
            const view = new Int16Array(chunk);
            let sum = 0;
            for (let i = 0; i < view.length; i++) {
              const v = view[i] / 32768;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / view.length);
            volumeRef.current = Math.min(1, rms * 5);
          },
          onError: showMicrophoneError,
        });
      }

      if (!recorder.isActive.current || cacheIdRef.current !== captureId || recordingClosedRef.current || drainingRef.current) return;
      startTimers();
    } catch {
      stopTimers();
      stopPreCapture();
      showMicrophoneError();
    }
  }, [recorder, startTimers, stopTimers, stopPreCapture, activateAudioSession, sendRecordingChunk, showMicrophoneError, clearAsrPreview]);

  // 服务端转写失败时保留本机录音，沿用原录入所用的账号及授权。
  const handleRecordingFailure = useCallback(async () => {
    deactivateAudioSession();
    streamingRef.current = false;
    const chunks = fullBufferRef.current;
    const id = cacheIdRef.current;
    const scope = recordingScopeRef.current;
    if (!id || !scope || chunks.length === 0) return;
    try {
      if (await captureStore.get(id)) return;
      const result = await saveFabCapture({
        chunks,
        asCommand: false,
        notebook: activeNotebookRef.current ?? null,
        userId: scope.userId,
        guestBatchId: scope.guestBatchId,
        localId: id,
        recordingCloudGrant: scope.cloudGrant,
        sourceContext: "fab",
      });
      if (result.saved && (getCurrentUser()?.id ?? null) === scope.userId) {
        fabNotify.info("录音已保存在本机，可在日记查看");
      }
    } catch (err) {
      console.error("[fab] Failed to recover local recording:", err);
      if ((getCurrentUser()?.id ?? null) === scope.userId) fabNotify.error("录音未能保存到本机，请检查存储空间");
    }
  }, [deactivateAudioSession]);

  const finishRecording = useCallback(
    async (asCommand: boolean) => {
      if (drainingRef.current) return;
      stopTimers();
      setLockedPaused(false);
      preBufferRef.current = [];
      const scope = recordingScopeRef.current;

      // 正常结束等 PCM 尾帧入缓冲；取消路径仍立即关门。
      try {
        drainingRef.current = Promise.resolve(recorder.stopRecording());
        await drainingRef.current;
      } catch (err: any) {
        console.error("[fab] stopRecording error:", err);
      } finally {
        drainingRef.current = null;
      }
      if (recordingClosedRef.current) return;
      recordingClosedRef.current = true;
      pausedRef.current = false;

      const wasStreaming = streamingRef.current;
      const client = gwClientRef.current;
      streamingRef.current = false;
      gwClientRef.current = null;
      clearAsrPreview();
      deactivateAudioSession();

      // M4：不提前清空 fullBufferRef——若 saveFabCapture 抛错，handleRecordingFailure 仍能
      // 拿到 chunks 兜底到旧 audio-cache。成功/失败后在结尾统一清空。
      const chunks = fullBufferRef.current;
      const sessionIdAtFinish = activeSessionIdRef.current;
      const captureId = cacheIdRef.current;

      // C1：指令录音 → 同步通知 gateway 执行三层指令路由（决策抽到 decideFinishDispatch）
      if (!scope) return;
      const { userId, guestBatchId, cloudGrant } = scope;
      const currentUserId = getCurrentUser()?.id ?? null;
      const canProcessInCloud = currentUserId === userId && canProcessCaptureInCloud(userId, cloudGrant);
      const wsConnected = !!(wasStreaming && canProcessInCloud && userId && client?.readyForUser(userId));
      if (wasStreaming && !wsConnected && userId && client?.readyForUser(userId)) {
        try { client.sendCaptureNow({ type: "asr.cancel", payload: {} }, userId); } catch { /* 本机录音继续保存 */ }
      }
      const dispatch = decideFinishDispatch({
        asCommand,
        wsConnected,
        sessionId: sessionIdAtFinish,
      });
      if (dispatch.type === "send_asr_stop_force_command" && userId && client) {
        try {
          // commandReleaseRef 打开，asr.done 监听器会把 transcript dispatch 到 forceCommand
          commandReleaseRef.current = true;
          awaitingCommandModeRef.current = true;
          client.sendCaptureNow({ type: "asr.stop", payload: dispatch.payload }, userId);
          // §7.3: 启动两级超时监测（12s / partial 后 8s）
          asrTimeoutRef.current?.notifyStopSent();
        } catch {
          // WS 失败不阻塞主流程，后续仍落地本地 capture
        }
      }

      // fix-cold-resume-silent-loss §2.1 / §2.3：录音结束立即本地落地
      // 不等 WS / token / ASR；saveFabCapture 内部触发 sync 调度器（有网时秒级同步）
      let savedOk = false;
      try {
        const sourceCtx: CaptureSource = asCommand ? "fab_command" : "fab";
        const result = await saveFabCapture({
          chunks,
          asCommand,
          notebook: activeNotebookRef.current ?? null,
          userId,
          guestBatchId,
          recordingCloudGrant: cloudGrant,
          sourceContext: sourceCtx,
          // fix-recording-display-latency：localId 与 asr.start 的 clientId 一致
          localId: captureId ?? undefined,
        });
        savedOk = result.saved !== null;
        if (savedOk && (getCurrentUser()?.id ?? null) === userId) {
          // 记录 localId 供 asr.done 标记 synced（C1 去重）
          if (wsConnected) lastCaptureLocalIdRef.current = result.saved?.localId ?? null;
          // UI 文案：指令模式区分 WS 已连 / 未连两种语义
          if (!canProcessInCloud) {
            fabNotify.info("录音已保存在本机，可在日记查看");
            if (userId && !readCaptureCloudChoice(userId)) {
              setRecordingConsentCapture(result.saved);
              setShowTextSheet(true);
            }
          } else if (asCommand) {
            if (wsConnected) {
              fabNotify.info("指令已记录，处理中...");
            } else {
              fabNotify.info("指令已记录，联网后执行");
            }
          } else {
            fabNotify.success("已记录");
          }
          // 通知时间线刷新（Phase 6 才真正合并本地，当前至少触发一次 refresh）
          emit("recording:uploaded");
          // 重置 UI
          setDisplayDuration(0);
        }
        // 保存完成（成功或短录音丢弃）→ 清空 fullBuffer
        if (cacheIdRef.current === captureId) {
          fullBufferRef.current = [];
          cacheIdRef.current = null;
          activeSessionIdRef.current = null;
        }
      } catch (err: any) {
        console.error("[fab] saveFabCapture failed:", err);
        if (cacheIdRef.current === captureId) {
          await handleRecordingFailure();
          if (cacheIdRef.current === captureId) {
            fullBufferRef.current = [];
            cacheIdRef.current = null;
            activeSessionIdRef.current = null;
          }
        }
        return;
      }

      // fix-recording-display-latency 场景 1.1：普通录音 + WS 在线 → 发 asr.stop，
      // gateway 用实时转写直接建单；指令模式走上面的 forceCommand 分支，不在此处理
      if (dispatch.type === "send_asr_stop" && !streamingRef.current && userId && client && canProcessCaptureInCloud(userId, cloudGrant)) {
        try {
          client.sendCaptureNow({ type: "asr.stop", payload: {} }, userId);
        } catch {
          // 忽略（WS 掉线时 HTTP 推送兜底，client_id 幂等保证不重复）
        }
      }

      if (!savedOk) {
        // 录音太短（<1s）→ 静默不提示
      }
    },
    [recorder, stopTimers, handleRecordingFailure, deactivateAudioSession, clearAsrPreview],
  );

  const cancelRecording = useCallback(async () => {
    stopTimers();
    pausedRef.current = false;
    setLockedPaused(false);
    commandReleaseRef.current = false;
    awaitingCommandModeRef.current = false;
    // §7.3: 取消录音 → 清掉等待中的 asr 超时
    asrTimeoutRef.current?.reset();
    const client = streamingRef.current ? gwClientRef.current : null;
    const userId = recordingScopeRef.current?.userId;
    streamingRef.current = false;
    // C3：取消录音 → 关闭门闩，丢弃后续尾帧
    recordingClosedRef.current = true;
    // M3：清空当前 sessionId
    activeSessionIdRef.current = null;
    preBufferRef.current = [];
    fullBufferRef.current = [];
    cacheIdRef.current = null;
    gwClientRef.current = null;

    recorder.cancelRecording();
    // 恢复系统音频
    deactivateAudioSession();

    if (client && userId) {
      try { client.sendCaptureNow({ type: "asr.cancel", payload: {} }, userId); } catch { /* 连接已关闭 */ }
    }

    setDisplayDuration(0);
    clearAsrPreview();
  }, [stopTimers, recorder, deactivateAudioSession, clearAsrPreview]);

  const fabRef = useRef<HTMLButtonElement>(null);
  const longPressTriggeredRef = useRef(false);

  const gestures = useFabGestures({
    onTap: () => {
      // 短按：取消延迟启动的 pre-capture，避免 AudioWorkletNode 创建报错
      if (preCaptureDelayRef.current) {
        clearTimeout(preCaptureDelayRef.current);
        preCaptureDelayRef.current = null;
      }
      stopPreCapture();
    },
    onLongPressStart: () => {
      longPressTriggeredRef.current = true;
      if (fabRef.current && pointerIdRef.current !== null) {
        try { fabRef.current.setPointerCapture(pointerIdRef.current); } catch {}
      }
      startRecording();
    },
    onSwipeLeft: () => cancelRecording(),
    onSwipeRight: () => {
      // phase transitions to "locked" by gesture hook
    },
    onSwipeUp: () => finishRecording(true), // v2: 上滑 = 指令模式，发送 forceCommand=true
    onRelease: () => finishRecording(false),
  });

  const { phase, swipeDirection, swipeProgress, deltaX, deltaY, reset, handlers } = gestures;
  resetRef.current = reset;

  const toggleLockedPause = useCallback(() => {
    setLockedPaused((prev) => {
      const next = !prev;
      pausedRef.current = next;
      if (next) {
        volumeRef.current = 0;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (phase === "idle" && !drainingRef.current && !streamingRef.current && recorder.isActive.current) {
      stopPreCapture();
    }
  }, [phase, recorder.isActive, stopPreCapture]);

  // 向父组件报告录音状态
  useEffect(() => {
    onRecordingChange?.(phase === "recording" || phase === "locked");
  }, [phase, onRecordingChange]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (waveRef.current) clearInterval(waveRef.current);
      recordingClosedRef.current = true;
      deactivateAudioSession();
    };
  }, []);

  // ─── Swipe-aware visual state ───
  const activeDirection = swipeDirection;
  const progress = swipeProgress;

  // FAB follows finger with elastic damping
  const fabOffsetX = phase === "recording" ? deltaX * 0.35 : 0;
  const fabOffsetY = phase === "recording" ? Math.min(0, -deltaY * 0.35) : 0;

  if (phase === "locked") {
    return (
      <RecordingImmersive
        duration={displayDuration}
        paused={lockedPaused}
        onTogglePause={toggleLockedPause}
        onCancel={() => {
          cancelRecording();
          reset();
        }}
        onDone={() => {
          finishRecording(false);
          reset();
        }}
      />
    );
  }

  // 弹窗打开时隐藏 FAB（仅在 idle 状态隐藏，避免录音中途消失）
  if (!visible && phase === "idle") return null;

  return (
    <>
      {/* ─── RECORDING: Full-screen immersive backdrop ─── */}
      {phase === "recording" && (
        <div
          className="fixed inset-0 z-30 pointer-events-none select-none"
          style={{ top: "calc(44px + env(safe-area-inset-top, 0px))" }}
        >
          {/* Dark theater backdrop */}
          <div
            className="absolute inset-0 transition-opacity duration-300"
            style={{
              background: "radial-gradient(ellipse 120% 100% at 50% 100%, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.95) 100%)",
            }}
          />

          {/* Colored glow based on swipe direction */}
          <div
            className="absolute inset-0 transition-all duration-200"
            style={{
              background:
                activeDirection === "left"
                  ? `radial-gradient(circle at ${30 - progress * 15}% 75%, rgba(239,68,68,${0.15 + progress * 0.2}) 0%, transparent 55%)`
                  : activeDirection === "up"
                    ? `radial-gradient(circle at 50% ${45 - progress * 20}%, rgba(245,158,11,${0.15 + progress * 0.2}) 0%, transparent 55%)`
                    : activeDirection === "right"
                      ? `radial-gradient(circle at ${70 + progress * 15}% 75%, rgba(16,185,129,${0.15 + progress * 0.2}) 0%, transparent 55%)`
                      : "radial-gradient(circle at 50% 85%, rgba(249,115,22,0.12) 0%, transparent 50%)",
            }}
          />

          {/* ─── TOP: Timer + status ─── */}
          <div className="absolute top-0 left-0 right-0 flex flex-col items-center pt-8">
            <div className="flex items-center gap-2.5 mb-3">
              <div className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse shadow-[0_0_8px_rgba(239,68,68,0.6)]" />
              <span className="text-[13px] tracking-[0.2em] text-white/50 uppercase font-medium">录音中</span>
            </div>
            <p className="text-5xl font-mono font-extralight text-white/90 tabular-nums tracking-[0.15em]">
              {formatDuration(displayDuration)}
            </p>
          </div>

          {/* ─── CENTER: Large waveform ─── */}
          <div className="absolute left-6 right-6 top-1/2 -translate-y-1/2 flex items-center justify-center">
            <div className="flex items-center justify-center gap-[4px] h-28 w-full max-w-sm">
              {waveHeights.map((h, i) => {
                const centerDist = Math.abs(i - 15.5) / 15.5;
                const falloff = 1 - centerDist * 0.4;
                const finalH = Math.max(4, h * falloff * 1.8);
                return (
                  <div
                    key={i}
                    className="rounded-full transition-all duration-[80ms]"
                    style={{
                      width: "4px",
                      height: `${finalH}px`,
                      backgroundColor:
                        activeDirection === "left"
                          ? `rgba(239,68,68,${0.4 + (finalH / 100) * 0.6})`
                          : activeDirection === "up"
                            ? `rgba(245,158,11,${0.4 + (finalH / 100) * 0.6})`
                            : activeDirection === "right"
                              ? `rgba(16,185,129,${0.4 + (finalH / 100) * 0.6})`
                              : `rgba(249,115,22,${0.35 + (finalH / 100) * 0.65})`,
                    }}
                  />
                );
              })}
            </div>
          </div>

          {/* ─── Real-time transcript ─── */}
          {(confirmedText || partialText) && (
            <div className="absolute left-8 right-8 top-[58%] flex justify-center">
              <p className="text-center text-base leading-relaxed max-w-xs">
                <span className="text-white/80">{confirmedText}</span>
                <span className="text-white/35">{partialText}</span>
              </p>
            </div>
          )}

          {/* ─── SWIPE ZONES: Large directional labels ─── */}
          {/* LEFT — Cancel */}
          <div
            className="absolute left-0 top-1/2 -translate-y-1/2 flex items-center transition-all duration-200"
            style={{
              opacity: activeDirection === "left" ? 0.7 + progress * 0.3 : activeDirection === "none" ? 0.65 : 0.15,
              transform: `translateY(-50%) translateX(${activeDirection === "left" ? 8 + progress * 12 : 8}px) scale(${activeDirection === "left" ? 1 + progress * 0.3 : 1})`,
            }}
          >
            <div className={cn(
              "flex items-center gap-1.5 px-3 py-1.5 rounded-full backdrop-blur-sm transition-all duration-200",
              activeDirection === "left"
                ? "bg-red-500/20 border border-red-500/30 shadow-[0_0_20px_rgba(239,68,68,0.2)]"
                : "bg-white/10 border border-white/15",
            )}>
              <X className={cn(
                "transition-all duration-200",
                activeDirection === "left" ? "w-5 h-5 text-red-400" : "w-4 h-4 text-white/60",
              )} />
              <span className={cn(
                "font-medium transition-all duration-200",
                activeDirection === "left"
                  ? "text-sm text-red-400"
                  : "text-xs text-white/70",
              )}>
                取消
              </span>
            </div>
          </div>

          {/* RIGHT — Lock */}
          <div
            className="absolute right-0 top-1/2 -translate-y-1/2 flex items-center transition-all duration-200"
            style={{
              opacity: activeDirection === "right" ? 0.7 + progress * 0.3 : activeDirection === "none" ? 0.65 : 0.15,
              transform: `translateY(-50%) translateX(${activeDirection === "right" ? -8 - progress * 12 : -8}px) scale(${activeDirection === "right" ? 1 + progress * 0.3 : 1})`,
            }}
          >
            <div className={cn(
              "flex items-center gap-1.5 px-3 py-1.5 rounded-full backdrop-blur-sm transition-all duration-200",
              activeDirection === "right"
                ? "bg-emerald-500/20 border border-emerald-500/30 shadow-[0_0_20px_rgba(16,185,129,0.2)]"
                : "bg-white/10 border border-white/15",
            )}>
              <Lock className={cn(
                "transition-all duration-200",
                activeDirection === "right" ? "w-5 h-5 text-emerald-400" : "w-4 h-4 text-white/60",
              )} />
              <span className={cn(
                "font-medium transition-all duration-200",
                activeDirection === "right"
                  ? "text-sm text-emerald-400"
                  : "text-xs text-white/70",
              )}>
                常驻
              </span>
            </div>
          </div>

          {/* UP — Command */}
          <div
            className="absolute top-[28%] left-1/2 -translate-x-1/2 flex items-center transition-all duration-200"
            style={{
              opacity: activeDirection === "up" ? 0.7 + progress * 0.3 : activeDirection === "none" ? 0.65 : 0.15,
              transform: `translateX(-50%) translateY(${activeDirection === "up" ? -progress * 16 : 0}px) scale(${activeDirection === "up" ? 1 + progress * 0.3 : 1})`,
            }}
          >
            <div className={cn(
              "flex items-center gap-1.5 px-3 py-1.5 rounded-full backdrop-blur-sm transition-all duration-200",
              activeDirection === "up"
                ? "bg-amber-500/20 border border-amber-500/30 shadow-[0_0_20px_rgba(245,158,11,0.2)]"
                : "bg-white/10 border border-white/15",
            )}>
              <Command className={cn(
                "transition-all duration-200",
                activeDirection === "up" ? "w-5 h-5 text-amber-400" : "w-4 h-4 text-white/60",
              )} />
              <span className={cn(
                "font-medium transition-all duration-200",
                activeDirection === "up"
                  ? "text-sm text-amber-400"
                  : "text-xs text-white/70",
              )}>
                指令
              </span>
            </div>
          </div>

          {/* BOTTOM CENTER — Release to send hint */}
          <div
            className="absolute bottom-[160px] left-1/2 -translate-x-1/2 transition-all duration-200"
            style={{
              opacity: activeDirection === "none" ? 0.8 : 0.2,
              transform: `translateX(-50%) scale(${activeDirection === "none" ? 1 : 0.85})`,
            }}
          >
            <div className="flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-white/10 backdrop-blur-sm border border-white/10">
              <Send className="w-4 h-4 text-white/50" />
              <span className="text-sm text-white/70 font-medium">松开发送</span>
            </div>
          </div>
        </div>
      )}

      {/* ─── FAB Button ─── */}
      <div
        data-testid="fab-button"
        data-guide="fab"
        className="fixed left-1/2 z-40"
        style={{
          bottom: showTextSheet ? "54px" : "calc(54px + var(--kb-offset, 0px))",
          transform: `translateX(-50%) translateX(${fabOffsetX}px) translateY(${fabOffsetY}px)`,
          transition: phase === "recording" ? "none" : "transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1), bottom 150ms ease-out",
        }}
      >
        {/* Processing capsule / Notify capsule */}
        {processing && phase === "idle" ? (
          <div
            className="flex items-center gap-2 h-12 px-4 rounded-full text-white animate-bubble-enter"
            style={{ background: "linear-gradient(135deg, #89502C, #C8845C)", boxShadow: "0 8px 24px rgba(28, 28, 24, 0.06)" }}
          >
            <Sparkles className="w-5 h-5 animate-spin-slow shrink-0" />
            <span className="text-sm font-medium whitespace-nowrap">{wittyText}</span>
          </div>
        ) : capsuleNotify && phase === "idle" ? (
          <div
            className="flex items-center gap-1.5 h-10 px-3.5 rounded-full text-white animate-bubble-enter"
            style={{
              background: capsuleNotify.level === "error"
                ? "linear-gradient(135deg, #9B2C2C, #C53030)"
                : capsuleNotify.level === "success"
                  ? "linear-gradient(135deg, #276749, #38A169)"
                  : "linear-gradient(135deg, #89502C, #C8845C)",
              boxShadow: "0 8px 24px rgba(28, 28, 24, 0.06)",
            }}
          >
            {capsuleNotify.level === "error" ? (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            ) : capsuleNotify.level === "success" ? (
              <Check className="w-4 h-4 shrink-0" />
            ) : null}
            <span className="text-sm font-medium whitespace-nowrap">{capsuleNotify.text}</span>
          </div>
        ) : (
          <>
            {/* Pressing ripples */}
            {phase === "pressing" && (
              <>
                <div className="absolute inset-0 rounded-full bg-primary/20 animate-fab-ripple" />
                <div
                  className="absolute inset-0 rounded-full bg-primary/15 animate-fab-ripple"
                  style={{ animationDelay: "0.4s" }}
                />
              </>
            )}

            {/* Recording ring — larger, more dramatic */}
            {phase === "recording" && (
              <>
                <div className="absolute -inset-3 rounded-full border-2 border-primary/40 animate-pulse pointer-events-none" />
                <div className="absolute -inset-6 rounded-full border border-primary/15 animate-pulse pointer-events-none" style={{ animationDelay: "0.5s" }} />
              </>
            )}

            <button
              ref={fabRef}
              type="button"
              {...handlers}
              onPointerDown={(e) => {
                longPressTriggeredRef.current = false;
                pendingMicFallbackRef.current = false;
                recordingScopeRef.current = getRecordingScope();
                preCaptureErrorRef.current = false;
                pointerIdRef.current = e.pointerId;
                // 延迟启动 pre-capture，短按(tap)时会在 onTap 中清除，避免无谓的 AudioContext 创建
                if (preCaptureDelayRef.current) clearTimeout(preCaptureDelayRef.current);
                preCaptureDelayRef.current = setTimeout(() => {
                  preCaptureDelayRef.current = null;
                  startPreCapture();
                }, 120);
                handlers.onPointerDown(e);
              }}
              onPointerUp={(e) => {
                if (!completeMicrophonePress(e.pointerId)) handlers.onPointerUp(e);
              }}
              onPointerCancel={(e) => {
                if (!completeMicrophonePress(e.pointerId)) handlers.onPointerCancel(e);
              }}
              onClick={() => {
                if (!longPressTriggeredRef.current) {
                  setShowTextSheet(true);
                }
              }}
              className={cn(
                "relative flex items-center justify-center rounded-full select-none touch-none transition-all duration-300",
                "text-white backdrop-blur-xl",
                phase === "idle" && "w-16 h-16",
                phase === "pressing" && "w-[70px] h-[70px] scale-105",
                phase === "recording" && "w-16 h-16",
              )}
              style={{
                background: phase === "recording"
                  ? "rgba(196,92,92,0.75)"
                  : "rgba(137,80,44,0.55)",
                boxShadow: "0 8px 24px rgba(28, 28, 24, 0.08), inset 0 1px 0 rgba(255,255,255,0.15)",
              }}
            >
              {phase === "idle" ? (
                <Mic className="w-8 h-8" />
              ) : (
                <Mic className={cn(
                  "transition-all duration-200",
                  phase === "recording" ? "w-8 h-8 animate-pulse" : "w-9 h-9",
                )} />
              )}
            </button>
          </>
        )}
      </div>

      <TextBottomSheet
        open={showTextSheet}
        onClose={() => {
          setShowTextSheet(false);
          setRecordingConsentCapture(null);
        }}
        recordingConsentCapture={recordingConsentCapture}
        onStartReview={onStartReview}
        onCommandMode={(text) => {
          setShowTextSheet(false);
          onOpenCommandChat?.(text);
        }}
        onSkillSelect={(skillName) => {
          setShowTextSheet(false);
          onOpenSkillChat?.(skillName);
        }}
        commandContext={commandContext}
        activeNotebook={activeNotebook}
        sourceContext={sourceContext}
        onRecordPress={() => {
          longPressTriggeredRef.current = true;
          recordingScopeRef.current = getRecordingScope();
          preCaptureErrorRef.current = false;
          gestures.forcePhase("locked");
          startRecording();
        }}
      />
    </>
  );
}
