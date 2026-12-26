"use client";

/**
 * usePendingCaptures — 时间线本地「同步中」占位条目数据源。
 *
 * regression: fix-timeline-capture-placeholder
 *
 * 背景：同步通道异常/离线时，录音与文字日记会先落地本地 captureStore 队列，
 *       但服务端还没有对应 Record，时间线不会显示 → 用户误以为内容丢失。
 *       本 hook 读取 captureStore 中 kind="diary" 且 syncStatus != "synced"
 *       的条目，交由占位卡片渲染，形成"捕获即可见"的体验。
 *
 * 刷新时机：
 *   - 挂载时读取一次
 *   - 监听 window "capture:created" 事件（FAB/悬浮气泡等捕获路径派发）
 *   - 存在 pending 条目期间轻量轮询（3s）；无 pending 时停表，避免空转
 *
 * 卸载清理：移除事件监听 + 清理轮询 interval。
 */

import { useState, useEffect, useCallback } from "react";
import { captureStore, type CaptureRecord } from "@/shared/lib/capture-store";
import { getCurrentUser } from "@/shared/lib/auth";
import { CAPTURE_CLOUD_CHOICE_EVENT, canProcessCaptureInCloud } from "@/shared/lib/capture-cloud-choice";
import { peekGuestBatchId } from "@/shared/lib/guest-session";
import { sendTodoTextCapture } from "@/features/capture/lib/text-capture";

/** 轮询间隔（ms）——仅在存在 pending 条目时生效 */
const POLL_INTERVAL_MS = 3000;

export interface UsePendingCapturesResult {
  /** 待同步的日记捕获条目（按 createdAt 倒序，最新在前） */
  pending: CaptureRecord[];
  /** 手动刷新（读取本地队列） */
  refresh: () => Promise<void>;
  /** 重试一条失败条目：复活为 captured 并触发同步 */
  retry: (localId: string) => Promise<void>;
  /** 删除一条本地条目 */
  remove: (localId: string) => Promise<void>;
}

export function usePendingCaptures(): UsePendingCapturesResult {
  const [pending, setPending] = useState<CaptureRecord[]>([]);

  const refresh = useCallback(async () => {
    try {
      const rows = await captureStore.listByKind("diary", Infinity);
      // 账号隔离（Phase3 审查）：同设备多账号切换时，上一账号的未同步条目
      // 不得展示给当前账号——只显示 guest 条目（userId=null，待懒绑定归属）
      // 与当前登录用户自己的条目
      const currentUserId = getCurrentUser()?.id ?? null;
      const guestBatch = peekGuestBatchId();
      const next = rows
        .filter((r) => r.syncStatus !== "synced")
        .filter((r) => {
          if (r.textCapture || r.recordingCloudGrant !== undefined) {
            if (currentUserId) return r.userId === currentUserId;
            return r.userId === null && !!guestBatch && r.guestBatchId === guestBatch;
          }
          return r.userId === null || r.userId === currentUserId;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      setPending(next);
    } catch {
      // jsdom / 隐私模式等 IndexedDB 不可用场景 → 视为无 pending，不崩溃
      setPending([]);
    }
  }, []);

  // 挂载读取一次 + 监听 capture:created 事件
  useEffect(() => {
    void refresh();
    if (typeof window === "undefined") return;
    const onCreated = () => {
      void refresh();
    };
    const onUserChange = () => {
      setPending([]);
      void refresh();
    };
    window.addEventListener("capture:created", onCreated);
    window.addEventListener("capture:updated", onCreated);
    window.addEventListener("capture:synced", onCreated);
    window.addEventListener("auth:user-changed", onUserChange);
    window.addEventListener(CAPTURE_CLOUD_CHOICE_EVENT, onCreated);
    window.addEventListener("storage", onCreated);
    return () => {
      window.removeEventListener("capture:created", onCreated);
      window.removeEventListener("capture:updated", onCreated);
      window.removeEventListener("capture:synced", onCreated);
      window.removeEventListener("auth:user-changed", onUserChange);
      window.removeEventListener(CAPTURE_CLOUD_CHOICE_EVENT, onCreated);
      window.removeEventListener("storage", onCreated);
    };
  }, [refresh]);

  // 仅在存在 pending 时轮询；pending 清空后 effect 依赖变化 → 自动停表
  const hasPending = pending.some((record) =>
    record.textCapture ? record.syncStatus === "syncing" ||
      (record.textCapture.context === "diary" &&
        record.syncStatus === "captured" &&
        canProcessCaptureInCloud(record.userId, record.textCapture.cloudGrant))
      : record.recordingCloudGrant === undefined ||
        canProcessCaptureInCloud(record.userId, record.recordingCloudGrant));
  useEffect(() => {
    if (!hasPending) return;
    const id = setInterval(() => {
      void refresh();
    }, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [hasPending, refresh]);

  const retry = useCallback(
    async (localId: string) => {
      try {
        const record = pending.find((item) => item.localId === localId);
        if (!record) return;
        const userId = getCurrentUser()?.id ?? null;
        if (record.textCapture) {
          if (!userId || record.userId !== userId || !canProcessCaptureInCloud(userId, record.textCapture.cloudGrant)) return;
          if (record.textCapture.context === "todo") {
            await sendTodoTextCapture(localId, userId);
            return;
          }
          const updated = await captureStore.updateIf(localId, (fresh) => {
            if (fresh.userId !== getCurrentUser()?.id || fresh.syncStatus !== "failed") return null;
            return { syncStatus: "captured", retryCount: 0, lastError: null, syncingAt: null };
          });
          if (!updated) return;
        } else {
          await captureStore.retryCapture(localId);
        }
        // 复活后立即触发一次同步尝试（sync-orchestrator 监听此事件）
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("capture:created"));
        }
      } catch {
        // 条目已被删除等 → 忽略
      } finally {
        await refresh();
      }
    },
    [pending, refresh],
  );

  const remove = useCallback(
    async (localId: string) => {
      try {
        const record = pending.find((item) => item.localId === localId);
        if (!record || (record.userId !== null && record.userId !== getCurrentUser()?.id)) return;
        await captureStore.delete(localId);
      } catch {
        // 忽略删除失败
      } finally {
        await refresh();
      }
    },
    [pending, refresh],
  );

  return { pending, refresh, retry, remove };
}
