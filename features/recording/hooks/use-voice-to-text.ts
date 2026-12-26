"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import { usePCMRecorder } from "./use-pcm-recorder";
import { getGatewayClient, type GatewayResponse } from "@/features/chat/lib/gateway-client";
// §7.3: ASR 完成超时降级
import { createAsrTimeoutMachine, type AsrTimeoutMachine } from "@/features/recording/lib/asr-timeout";
import { createAsrSentences } from "@/features/recording/lib/asr-sentences";

export interface UseVoiceToTextOptions {
  onTranscript: (text: string) => void;
  onError?: (msg: string) => void;
  sourceContext?: "chat" | "review";
}

export interface UseVoiceToTextReturn {
  recording: boolean;
  confirmedText: string;
  partialText: string;
  start: () => Promise<void>;
  stop: () => void;
  cancel: () => void;
}

export function useVoiceToText({
  onTranscript,
  onError,
  sourceContext = "chat",
}: UseVoiceToTextOptions): UseVoiceToTextReturn {
  const [recording, setRecording] = useState(false);
  const [confirmedText, setConfirmedText] = useState("");
  const [partialText, setPartialText] = useState("");
  const [asrSentences] = useState(createAsrSentences);
  const clearAsrPreview = useCallback(() => {
    asrSentences.clear();
    setConfirmedText("");
    setPartialText("");
  }, [asrSentences]);
  const recorder = usePCMRecorder();
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const recordingRef = useRef(false);
  const stoppingRef = useRef(false);
  const unsubRef = useRef<(() => void) | null>(null);
  // §7.3: asr.stop 发出后两级超时机
  const asrTimeoutRef = useRef<AsrTimeoutMachine | null>(null);

  // cleanup on unmount
  useEffect(() => {
    asrTimeoutRef.current = createAsrTimeoutMachine({
      onTimeout: () => {
        // 降级：交给调用方处理"指令已保存，将在联网后执行"文案，同时复位录音状态
        onErrorRef.current?.("录音已保存，转写将在联网后自动完成");
        setRecording(false);
        recordingRef.current = false;
        clearAsrPreview();
        unsubRef.current?.();
        unsubRef.current = null;
      },
    });
    return () => {
      unsubRef.current?.();
      unsubRef.current = null;
      asrSentences.clear();
      asrTimeoutRef.current?.reset();
      asrTimeoutRef.current = null;
    };
  }, [asrSentences, clearAsrPreview]);

  const start = useCallback(async () => {
    if (recorder.isActive.current || recordingRef.current) return;

    try {
      const client = getGatewayClient();

      if (!client.connected) {
        client.connect();
        const ready = await client.waitForReady();
        if (!ready) {
          // Phase 7 §5.3：捕获路径不再阻塞式报错。
          // ws 不可用时静默退出，SyncStatusBanner 会统一提示。
          // 录音本身已由上层通过 captureStore 落地（§2.4），此处仅跳过实时 ASR。
          return;
        }
      }

      clearAsrPreview();
      // 监听 ASR 消息
      unsubRef.current?.();
      unsubRef.current = client.onMessage((msg: GatewayResponse) => {
        if (!recordingRef.current && msg.type !== "asr.done") return;

        switch (msg.type) {
          case "asr.partial":
            asrTimeoutRef.current?.notifyPartial();
            setPartialText(msg.payload.text);
            break;
          case "asr.sentence":
            setConfirmedText(asrSentences.append(msg.payload));
            setPartialText("");
            break;
          case "asr.done": {
            const lateRes = asrTimeoutRef.current?.notifyDone();
            if (lateRes?.isLate === true) {
              // §7.3 迟到：UI 已复位，仅静默丢弃（transcript 无处显示）
              break;
            }
            const transcript = (msg.payload.transcript || "").trim();
            if (transcript) {
              onTranscriptRef.current(transcript);
            }
            setRecording(false);
            recordingRef.current = false;
            clearAsrPreview();
            unsubRef.current?.();
            unsubRef.current = null;
            break;
          }
          case "asr.error": {
            const lateErr = asrTimeoutRef.current?.notifyError();
            if (lateErr?.isLate === true) break;
            onErrorRef.current?.(msg.payload.message || "语音识别失败");
            setRecording(false);
            recordingRef.current = false;
            clearAsrPreview();
            unsubRef.current?.();
            unsubRef.current = null;
            break;
          }
        }
      });

      // 发送 asr.start（saveAudio: false → transcript-only 模式）
      client.send({
        type: "asr.start",
        payload: {
          mode: "realtime",
          sourceContext,
          saveAudio: false,
        },
      });

      // 启动 PCM 录音
      await recorder.startRecording({
        onPCMData: (chunk) => {
          client.sendBinary(chunk);
        },
        onError: (err) => {
          onErrorRef.current?.(`录音错误: ${err.message}`);
          setRecording(false);
          recordingRef.current = false;
          clearAsrPreview();
        },
      });

      setRecording(true);
      recordingRef.current = true;
    } catch (err: any) {
      onErrorRef.current?.(`无法开始录音: ${err.message}`);
      clearAsrPreview();
    }
  }, [asrSentences, clearAsrPreview, recorder, sourceContext]);

  const stop = useCallback(async () => {
    if (!recordingRef.current || stoppingRef.current) return;
    const unsubscribe = unsubRef.current;
    stoppingRef.current = true;
    try {
      await recorder.stopRecording();
    } finally {
      stoppingRef.current = false;
    }
    if (!recordingRef.current || unsubRef.current !== unsubscribe) return;

    const client = getGatewayClient();
    client.send({
      type: "asr.stop",
      payload: { saveAudio: false, forceCommand: true },
    });
    // §7.3: 启动两级超时（12s / partial 后 8s），超时交给降级处理
    asrTimeoutRef.current?.notifyStopSent();
    // recording 状态会在 asr.done 回调或降级时置 false
  }, [recorder]);

  const cancel = useCallback(() => {
    if (!recordingRef.current) return;

    recorder.cancelRecording();
    setRecording(false);
    recordingRef.current = false;
    clearAsrPreview();
    // §7.3: 取消时清除等待中的 asr 超时
    asrTimeoutRef.current?.reset();

    const client = getGatewayClient();
    client.send({ type: "asr.cancel", payload: {} });

    unsubRef.current?.();
    unsubRef.current = null;
  }, [recorder, clearAsrPreview]);

  return {
    recording,
    confirmedText,
    partialText,
    start,
    stop,
    cancel,
  };
}
