"use client";

/**
 * CapturePlaceholderCard — 时间线「同步中」占位卡片。
 *
 * regression: fix-timeline-capture-placeholder
 *
 * 用途：本地已捕获但尚未同步到服务端的日记条目，在时间线顶部以轻量卡片呈现，
 *       让用户在通道异常/离线时也能确认"内容已落地"，避免误以为丢失。
 *
 * 设计：
 *   - 卡片根元素带 data-testid="capture-syncing-indicator"（既有 E2E 锚点）
 *   - 视觉与 note-card / TimelineCard 一致（圆角卡片、时间戳、静音色），保持轻量
 *   - 同步状态复用共享组件 SyncStatusIndicator（禁止另造指示器），
 *     failed 态由其内置的重试/删除交互接管
 *   - 语音无转写文本 → 显示占位文案「语音记录」
 */

import { Clock } from "lucide-react";
import { useState } from "react";
import { SyncStatusIndicator } from "@/components/sync/sync-status-indicator";
import { canProcessCaptureInCloud } from "@/shared/lib/capture-cloud-choice";
import { captureStore, type CaptureRecord } from "@/shared/lib/capture-store";
import { MiniAudioPlayer } from "./mini-audio-player";

export interface CapturePlaceholderCardProps {
  capture: CaptureRecord;
  /** 失败态重试：调用方触发 captureStore.retryCapture + triggerSync */
  onRetry?: () => void | Promise<void>;
  /** 失败态删除：调用方触发 captureStore.delete */
  onDelete?: () => void | Promise<void>;
}

/**
 * 将 UTC ISO 时间戳渲染为本地时:分。
 * 时区契约：直接 new Date(iso) 由浏览器按本地时区解析，禁止 toISOString().split。
 */
function formatLocalTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function getTextState(capture: CaptureRecord): { label: string; retry: boolean } {
  const textCapture = capture.textCapture!;
  const cloudAllowed = canProcessCaptureInCloud(capture.userId, textCapture.cloudGrant);
  if (textCapture.context === "todo") {
    if (textCapture.todoDelivery === "completed") return { label: "待办已识别，原文已保存在本机", retry: false };
    if (textCapture.todoDelivery === "uncertain") {
      if (capture.lastError === "todo_processing_failed") {
        return { label: "待办识别失败，原文已保存在本机", retry: false };
      }
      if (capture.syncingAt && Date.now() - Date.parse(capture.syncingAt) < 32_000) {
        return { label: "本机已保存，正在等待待办结果", retry: false };
      }
      return { label: "已发出，处理结果待确认", retry: false };
    }
    if (cloudAllowed) return { label: "本机已保存，待办未发出", retry: true };
  }
  if (!cloudAllowed) {
    return {
      label: textCapture.cloudGrant ? "本机已保存，已停止云端处理" : "仅保存在本机",
      retry: false,
    };
  }
  if (capture.syncStatus === "failed" || capture.lastError) {
    return { label: "本机已保存，云端处理失败", retry: capture.syncStatus === "failed" };
  }
  const processing = capture.syncStatus === "syncing";
  return { label: processing ? "本机已保存，云端处理中" : "本机已保存，等待云端处理", retry: false };
}

export function CapturePlaceholderCard({
  capture,
  onRetry,
  onDelete,
}: CapturePlaceholderCardProps) {
  const [audio, setAudio] = useState<ArrayBuffer | null>(null);
  const [audioError, setAudioError] = useState(false);
  // 语音无转写文本（null / 纯空白）→ 占位文案
  const hasText = !!(capture.text && capture.text.trim());
  const displayText = hasText ? capture.text! : "语音记录";
  const textState = capture.textCapture ? getTextState(capture) : null;
  const localRecording = capture.recordingCloudGrant !== undefined
    ? !canProcessCaptureInCloud(capture.userId, capture.recordingCloudGrant)
    : !textState && !!capture.audioLocalId;

  const loadLocalAudio = async () => {
    if (!capture.audioLocalId) return;
    try {
      const result = await captureStore.getAudioBlob(capture.audioLocalId);
      if (!result) {
        setAudioError(true);
        return;
      }
      setAudio(result.pcmData);
      setAudioError(false);
    } catch {
      setAudioError(true);
    }
  };

  return (
    <div
      data-testid="capture-syncing-indicator"
      data-local-id={capture.localId}
      data-sync-status={capture.syncStatus}
      className="rounded-2xl p-5 bg-card shadow-sm border border-border/40 animate-card-enter"
    >
      {/* Meta row: 时间戳 + 同步状态指示器 */}
      <div className="flex items-center gap-1.5 mb-2 text-[11px] text-muted-foreground/60">
        <Clock className="w-3 h-3" />
        <span className="font-mono tabular-nums">{formatLocalTime(capture.createdAt)}</span>
        {textState ? (
          <>
            <span data-testid="text-capture-status" role="status">{textState.label}</span>
            {textState.retry && (
              <button type="button" data-testid="text-capture-retry" onClick={onRetry} className="min-h-8 px-2 text-primary underline">
                重试
              </button>
            )}
          </>
        ) : localRecording ? (
          <span>仅保存在本机</span>
        ) : (
          <SyncStatusIndicator
            status={capture.syncStatus}
            retryCount={capture.retryCount}
            lastError={capture.lastError}
            onRetry={onRetry}
            onDelete={onDelete}
          />
        )}
      </div>

      {/* 正文（或语音占位文案）*/}
      <div className="text-[15px] leading-[1.7] text-foreground/85 whitespace-pre-wrap break-words">
        {displayText}
      </div>
      {localRecording && capture.audioLocalId && (
        audio ? <MiniAudioPlayer recordId={capture.localId} localPcmData={audio} /> : (
          <button type="button" onClick={() => void loadLocalAudio()} className="min-h-10 text-sm text-primary underline">
            {audioError ? "本机录音加载失败，重试" : "打开本机录音"}
          </button>
        )
      )}
    </div>
  );
}
