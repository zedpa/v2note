import { getCurrentUser } from "@/shared/lib/auth";
import { canProcessCaptureInCloud, readCaptureCloudChoice } from "@/shared/lib/capture-cloud-choice";
import { captureStore, type CaptureRecord } from "@/shared/lib/capture-store";
import { getOrCreateGuestBatchId } from "@/shared/lib/guest-session";

export function notifyTextCaptureChanged(localId: string): void {
  window.dispatchEvent(new CustomEvent("capture:updated", { detail: { localId } }));
}

export function saveTextCapture(
  text: string,
  context: "diary" | "todo",
  notebook: string | null,
  excerpt: boolean,
  userId: string | null,
): Promise<CaptureRecord> {
  return captureStore.create({
    kind: "diary",
    text,
    audioLocalId: null,
    sourceContext: "fab",
    forceCommand: false,
    notebook,
    userId,
    guestBatchId: userId ? null : getOrCreateGuestBatchId(),
    textCapture: {
      context,
      excerpt,
      cloudGrant: readCaptureCloudChoice(userId)?.grant ?? null,
    },
  });
}

/** 待办请求只在用户提交或明确重试时发送。用事务避免不同窗口重复发出同一条。 */
export async function sendTodoTextCapture(localId: string, userId: string): Promise<void> {
  let capture: CaptureRecord | null = null;
  const claimed = await captureStore.updateIf(localId, (record) => {
    if (
      getCurrentUser()?.id !== userId ||
      record.userId !== userId ||
      record.textCapture?.context !== "todo" ||
      !canProcessCaptureInCloud(userId, record.textCapture.cloudGrant) ||
      record.textCapture.todoDelivery === "uncertain" ||
      record.textCapture.todoDelivery === "completed"
    ) return null;
    capture = record;
    return {
      syncStatus: "syncing",
      syncingAt: new Date().toISOString(),
      lastError: null,
      textCapture: { ...record.textCapture, todoDelivery: "uncertain" },
    };
  });
  if (!claimed || !capture) return;
  const entry = capture as CaptureRecord;
  const textCapture = entry.textCapture!;
  notifyTextCaptureChanged(localId);

  let sent = false;
  let completed = false;
  let lastError: string | null = null;
  try {
    const { getGatewayClient } = await import("@/features/chat/lib/gateway-client");
    const client = getGatewayClient();
    if (!client.connected) client.connect();
    if (getCurrentUser()?.id === userId && canProcessCaptureInCloud(userId, textCapture.cloudGrant)) {
      sent = client.sendCaptureNow({
        type: "process",
        payload: { text: entry.text!, sourceContext: "todo", client_id: localId },
      }, userId);
      if (sent) {
        const result = await client.onceResponse(
          "process.result",
          (payload) => payload?.client_id === localId && getCurrentUser()?.id === userId,
          30_000,
        ) as { error?: unknown };
        completed = typeof result.error !== "string";
        if (!completed) lastError = "todo_processing_failed";
      }
    }
  } catch {
    // 请求发出后断开时无法判断服务端状态，保留原文并禁止重复执行。
  } finally {
    await captureStore.update(localId, {
      syncStatus: "captured",
      syncingAt: null,
      lastError: lastError ?? (sent ? null : "todo_unsent"),
      textCapture: {
        ...textCapture,
        todoDelivery: completed ? "completed" : sent ? "uncertain" : "unsent",
      },
    });
    notifyTextCaptureChanged(localId);
  }
}
