import { toast } from "sonner";
import { deleteTodo } from "@/shared/lib/api/todos";
import { getCurrentUser } from "@/shared/lib/auth";
import { cancelTodoReminder } from "@/shared/lib/notifications";
import { showUndoToast, UNDO_DURATION } from "../hooks/use-undo-toast";

const storagePrefix = "v2note:pending-todo-delete:";
const accountPrefix = (userId: string) => `${storagePrefix}${encodeURIComponent(userId)}:`;
const storageKey = (userId: string, id: string) => accountPrefix(userId) + id;

type Change = { userId: string; removedId?: string; refresh?: boolean };
const listeners = new Set<(change: Change) => void>();
const timers = new Map<string, { timeout: ReturnType<typeof setTimeout>; toastId?: string | number }>();
const committing = new Set<string>();
let initialized = false;

function notify(change: Change) {
  for (const listener of listeners) listener(change);
}

function readEntries(userId: string) {
  const entries = new Map<string, number>();
  const prefix = accountPrefix(userId);
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const deadline = Number(localStorage.getItem(key));
      if (deadline > 0 && Number.isFinite(deadline)) entries.set(key.slice(prefix.length), deadline);
    }
  } catch {
    // The browser may restrict access to local storage.
  }
  return entries;
}

export function pendingTodoDeletes(userId: string) {
  return new Set(readEntries(userId).keys());
}

function clearTimer(key: string) {
  const timer = timers.get(key);
  if (!timer) return;
  clearTimeout(timer.timeout);
  if (timer.toastId !== undefined) toast.dismiss(timer.toastId);
  timers.delete(key);
}

async function commitDelete(userId: string, id: string, deadline: number) {
  const key = storageKey(userId, id);
  if (getCurrentUser()?.id !== userId || committing.has(key)) return;
  if (Number(localStorage.getItem(key)) !== deadline) return;
  if (Date.now() < deadline) {
    armTimer(userId, id, deadline);
    return;
  }

  committing.add(key);
  let removed = false;
  try {
    await deleteTodo(id, userId);
    removed = true;
  } catch (error) {
    removed = (error as { status?: number })?.status === 404;
  } finally {
    committing.delete(key);
  }

  if (removed || getCurrentUser()?.id === userId) {
    localStorage.removeItem(key);
    notify({ userId, removedId: removed ? id : undefined, refresh: true });
    if (removed) void cancelTodoReminder(id).catch(() => {});
    if (getCurrentUser()?.id === userId) {
      if (removed) toast.success("待办已删除");
      else toast.error("删除失败，请重试");
    }
  }
}

function armTimer(userId: string, id: string, deadline: number, message?: string) {
  const key = storageKey(userId, id);
  if (timers.has(key) || committing.has(key)) return;
  const remaining = Math.max(0, deadline - Date.now());
  const toastId = remaining > 0 ? showUndoToast({
    message: message ?? "将删除待办",
    duration: remaining,
    onUndo: () => {
      if (getCurrentUser()?.id !== userId || Date.now() >= deadline) return;
      try {
        if (Number(localStorage.getItem(key)) !== deadline) return;
        localStorage.removeItem(key);
        clearTimer(key);
        notify({ userId });
      } catch {
        toast.error("撤销失败，请重试");
      }
    },
  }) : undefined;
  const timeout = setTimeout(() => {
    clearTimer(key);
    const commit = () => commitDelete(userId, id, deadline);
    const result = navigator.locks?.request(key, commit) ?? commit();
    void result.catch(() => {
      if (getCurrentUser()?.id === userId) toast.error("删除失败，请刷新后重试");
    });
  }, remaining);
  timers.set(key, { timeout, toastId });
}

function syncPendingDeletes() {
  const userId = getCurrentUser()?.id;
  const entries = userId ? readEntries(userId) : new Map<string, number>();
  const keys = new Set(userId ? [...entries.keys()].map((id) => storageKey(userId, id)) : []);
  for (const key of timers.keys()) {
    if (!keys.has(key)) clearTimer(key);
  }
  if (!userId) return;
  for (const [id, deadline] of entries) armTimer(userId, id, deadline);
}

export function subscribePendingDeletes(listener: (change: Change) => void) {
  listeners.add(listener);
  if (!initialized) {
    initialized = true;
    window.addEventListener("auth:user-changed", syncPendingDeletes);
    window.addEventListener("storage", (event) => {
      const userId = getCurrentUser()?.id;
      if (!userId || !event.key?.startsWith(accountPrefix(userId))) return;
      clearTimer(event.key);
      syncPendingDeletes();
      notify({ userId, refresh: event.newValue === null && Number(event.oldValue) <= Date.now() });
    });
  }
  syncPendingDeletes();
  return () => { listeners.delete(listener); };
}

export function deferTodoDelete(userId: string, id: string, title: string) {
  const key = storageKey(userId, id);
  try {
    if (localStorage.getItem(key) !== null) return true;
    const deadline = Date.now() + UNDO_DURATION;
    localStorage.setItem(key, String(deadline));
    armTimer(userId, id, deadline, `将删除「${title}」`);
    notify({ userId });
    return true;
  } catch {
    toast.error("删除失败，请重试");
    return false;
  }
}
