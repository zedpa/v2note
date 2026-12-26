"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { toast } from "sonner";
import { getDeviceId } from "@/shared/lib/device";
import { getCurrentUser } from "@/shared/lib/auth";
import { on } from "@/features/recording/lib/events";
import { listTodos, listProjects, createTodo as apiCreateTodo, updateTodo as apiUpdateTodo } from "@/shared/lib/api/todos";
import { cancelTodoReminder, syncTodoReminders } from "@/shared/lib/notifications";
import type { TodoDTO } from "../lib/todo-types";
import { filterByDate, groupByTimeSlot, buildProjectGroups } from "../lib/todo-grouping";
import { getLocalToday } from "../lib/date-utils";
import { getPostponedSchedule } from "../lib/postpone-schedule";
import { deferTodoDelete, pendingTodoDeletes, subscribePendingDeletes } from "../lib/pending-deletes";
import { showUndoToast } from "./use-undo-toast";

type TodoUpdate = Parameters<typeof apiUpdateTodo>[1];
type UndoToastId = ReturnType<typeof showUndoToast>;

function applyUpdate(todo: TodoDTO, fields: TodoUpdate): TodoDTO {
  const next = { ...todo, ...fields };
  if (fields.scheduled_start !== undefined || fields.reminder_before !== undefined) {
    const start = next.scheduled_start ? new Date(next.scheduled_start).getTime() : NaN;
    const minutes = next.reminder_before ?? 0;
    next.reminder_at = Number.isFinite(start) && minutes > 0
      ? new Date(start - minutes * 60_000).toISOString()
      : null;
  }
  return next;
}

function matchesUpdate(todo: TodoDTO, fields: TodoUpdate) {
  return Object.entries(fields).every(([field, value]) => {
    const actual = todo[field as keyof TodoDTO];
    if (typeof actual === "string" && typeof value === "string" &&
      (field === "scheduled_start" || field === "scheduled_end")) {
      return actual === value || new Date(actual).getTime() === new Date(value).getTime();
    }
    return actual === value;
  });
}

export function useTodoStore() {
  const [todos, setTodos] = useState<TodoDTO[]>([]);
  const [projects, setProjects] = useState<TodoDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState(getLocalToday);
  const [pendingDeletes, setPendingDeletes] = useState<Set<string>>(() => new Set());

  const todosRef = useRef<TodoDTO[]>([]);
  const loaded = useRef(false);
  const requestId = useRef(0);
  const revision = useRef(0);
  const account = useRef<string | undefined>(undefined);
  const mounted = useRef(false);
  const writes = useRef(new Map<string, symbol>());
  const undoToasts = useRef(new Map<string, UndoToastId>());
  const reminderSync = useRef(Promise.resolve());

  const replaceTodos = useCallback((next: TodoDTO[]) => {
    todosRef.current = next;
    setTodos(next);
  }, []);

  const dismissUndo = useCallback((id: string) => {
    const toastId = undoToasts.current.get(id);
    if (toastId !== undefined) toast.dismiss(toastId);
    undoToasts.current.delete(id);
  }, []);

  const refresh = useCallback(async (): Promise<boolean> => {
    const userId = account.current;
    const request = ++requestId.current;
    const startRevision = revision.current;
    const stillCurrent = () => mounted.current && request === requestId.current
      && userId === getCurrentUser()?.id && startRevision === revision.current
      && writes.current.size === 0;

    if (!userId) {
      setLoading(false);
      return false;
    }
    if (!loaded.current) {
      setLoading(true);
      setError(null);
    }
    try {
      await getDeviceId();
      if (userId !== getCurrentUser()?.id) return false;
      const [todosData, projectsData] = await Promise.all([
        listTodos(userId),
        listProjects(userId).catch(() => null),
      ]);
      if (!stillCurrent()) return false;

      replaceTodos(todosData);
      if (projectsData) setProjects(projectsData);
      loaded.current = true;
      setError(null);
      reminderSync.current = reminderSync.current.then(async () => {
        if (stillCurrent()) {
          await syncTodoReminders(todosData, stillCurrent);
        }
      }).catch(() => {});
      return true;
    } catch (e) {
      if (stillCurrent() && !loaded.current) {
        setError(e instanceof Error ? e.message : "加载待办失败");
      }
      return false;
    } finally {
      if (stillCurrent()) setLoading(false);
    }
  }, [replaceTodos]);

  useEffect(() => {
    mounted.current = true;
    account.current = getCurrentUser()?.id;
    setPendingDeletes(account.current ? pendingTodoDeletes(account.current) : new Set());
    void refresh();
    const unsubscribeProcessed = on("recording:processed", () => refresh());
    const unsubscribeDeletes = subscribePendingDeletes(({ userId, removedId, refresh: shouldRefresh }) => {
      if (userId !== account.current || userId !== getCurrentUser()?.id) return;
      if (removedId) {
        revision.current++;
        replaceTodos(todosRef.current.filter((todo) => todo.id !== removedId));
        reminderSync.current = reminderSync.current.then(() => cancelTodoReminder(removedId)).catch(() => {});
      }
      setPendingDeletes(pendingTodoDeletes(userId));
      if (shouldRefresh) void refresh();
    });

    const onAccountChange = () => {
      const nextUserId = getCurrentUser()?.id;
      if (account.current === nextUserId) return;
      account.current = nextUserId;
      revision.current++;
      writes.current.clear();
      for (const id of undoToasts.current.keys()) dismissUndo(id);
      const previousTodos = todosRef.current;
      reminderSync.current = reminderSync.current.then(async () => {
        for (const todo of previousTodos) await cancelTodoReminder(todo.id);
      }).catch(() => {});
      loaded.current = false;
      replaceTodos([]);
      setProjects([]);
      setError(null);
      setSelectedDate(getLocalToday());
      setPendingDeletes(nextUserId ? pendingTodoDeletes(nextUserId) : new Set());
      void refresh();
    };
    window.addEventListener("auth:user-changed", onAccountChange);

    let cancelled = false;
    let removeResumeListener: (() => void) | undefined;
    void (async () => {
      try {
        const { App } = await import("@capacitor/app");
        const listener = await App.addListener("resume", () => { void refresh(); });
        if (cancelled) void listener.remove();
        else removeResumeListener = () => { void listener.remove(); };
      } catch {
        // Web has no native resume event.
      }
    })();

    return () => {
      cancelled = true;
      mounted.current = false;
      requestId.current++;
      unsubscribeProcessed();
      unsubscribeDeletes();
      window.removeEventListener("auth:user-changed", onAccountChange);
      removeResumeListener?.();
      for (const id of undoToasts.current.keys()) dismissUndo(id);
    };
  }, [dismissUndo, refresh, replaceTodos]);

  const changeTodo = useCallback(async (todo: TodoDTO, fields: TodoUpdate, failure?: string) => {
    const userId = getCurrentUser()?.id;
    if (!userId || account.current !== userId || writes.current.has(todo.id) || pendingTodoDeletes(userId).has(todo.id)) {
      return false;
    }
    const write = Symbol();
    const isCurrent = () => mounted.current && getCurrentUser()?.id === userId
      && writes.current.get(todo.id) === write;

    dismissUndo(todo.id);
    writes.current.set(todo.id, write);
    revision.current++;
    const updated = applyUpdate(todo, fields);
    replaceTodos(todosRef.current.map((item) => item.id === todo.id ? updated : item));
    try {
      await apiUpdateTodo(todo.id, fields, userId);
      if (isCurrent()) {
        reminderSync.current = reminderSync.current.then(async () => {
          if (!mounted.current || userId !== getCurrentUser()?.id) return;
          const current = todosRef.current.find((item) => item.id === todo.id);
          if (!current || !matchesUpdate(current, fields)) return;
          const reminder = current.reminder_at && new Date(current.reminder_at).getTime() > Date.now()
            ? current.reminder_at : null;
          await syncTodoReminders([{ ...current, reminder_at: reminder }]);
        }).catch(() => {});
      }
      return isCurrent();
    } catch {
      if (isCurrent()) {
        replaceTodos(todosRef.current.map((item) => item.id === todo.id ? todo : item));
        if (failure) toast.error(failure);
      }
      return false;
    } finally {
      if (writes.current.get(todo.id) === write) {
        writes.current.delete(todo.id);
        revision.current++;
        if (mounted.current && account.current === userId) void refresh();
      }
    }
  }, [dismissUndo, refresh, replaceTodos]);

  const changeWithUndo = useCallback(async (
    todo: TodoDTO,
    fields: TodoUpdate,
    previous: TodoUpdate,
    message: string,
    failure: string,
  ) => {
    const userId = account.current;
    if (!await changeTodo(todo, fields, failure)) return false;
    const offerUndo = (retry: boolean) => {
      const toastId: UndoToastId = showUndoToast({
        message: retry ? "撤销失败" : message,
        label: retry ? "重试" : "撤销",
        onClose: () => {
          if (undoToasts.current.get(todo.id) === toastId) undoToasts.current.delete(todo.id);
        },
        onUndo: async () => {
          if (undoToasts.current.get(todo.id) !== toastId || userId !== getCurrentUser()?.id) return;
          const current = todosRef.current.find((item) => item.id === todo.id);
          if (retry && current && matchesUpdate(current, previous)) {
            toast.success("已撤销");
            return;
          }
          if (!current || !matchesUpdate(current, fields)) {
            toast.error("待办已更新，无法撤销");
            return;
          }
          if (await changeTodo(current, previous)) {
            toast.success("已撤销");
          } else if (mounted.current && userId === getCurrentUser()?.id && !undoToasts.current.has(todo.id)) {
            offerUndo(true);
          }
        },
      });
      undoToasts.current.set(todo.id, toastId);
    };
    offerUndo(false);
    return true;
  }, [changeTodo]);

  const toggle = useCallback(async (id: string) => {
    const todo = todosRef.current.find((item) => item.id === id);
    if (!todo) return false;
    const done = !todo.done;
    const action = done ? "完成" : "取消完成";
    const message = done ? "已完成" : "已取消完成";
    return changeWithUndo(todo, { done }, { done: todo.done }, `${message}「${todo.text.slice(0, 15)}」`, `${action}失败，请重试`);
  }, [changeWithUndo]);

  const postpone = useCallback(async (id: string) => {
    const todo = todosRef.current.find((item) => item.id === id);
    if (!todo) return false;
    const fields = getPostponedSchedule(todo);
    const previous: TodoUpdate = { scheduled_start: todo.scheduled_start };
    if (fields.scheduled_end !== undefined) previous.scheduled_end = todo.scheduled_end;
    const date = fields.scheduled_start.slice(0, 10);
    return changeWithUndo(todo, fields, previous, `已推迟「${todo.text.slice(0, 15)}」到 ${date}`, "推迟失败，请重试");
  }, [changeWithUndo]);

  const remove = useCallback((id: string) => {
    const userId = getCurrentUser()?.id;
    if (!userId || account.current !== userId || writes.current.has(id)) return false;
    const todo = todosRef.current.find((item) => item.id === id);
    if (!todo) return false;
    const queued = deferTodoDelete(userId, id, todo.text.slice(0, 15));
    if (queued) dismissUndo(id);
    return queued;
  }, [dismissUndo]);

  const create = useCallback(async (params: Parameters<typeof apiCreateTodo>[0]) => {
    const userId = account.current;
    if (!userId) throw new Error("请先登录");
    const result = await apiCreateTodo(params, userId);
    await refresh();
    return result;
  }, [refresh]);

  const update = useCallback(async (id: string, params: TodoUpdate) => {
    const todo = todosRef.current.find((item) => item.id === id);
    return !!todo && changeTodo(todo, params, "保存失败，请重试");
  }, [changeTodo]);

  const allTodos = useMemo(() => todos.filter((todo) => !pendingDeletes.has(todo.id)), [todos, pendingDeletes]);
  const dateTodos = useMemo(() => filterByDate(allTodos, selectedDate), [allTodos, selectedDate]);
  const timeSlotGroups = useMemo(() => groupByTimeSlot(dateTodos), [dateTodos]);
  const projectGroups = useMemo(() => buildProjectGroups(allTodos, projects), [allTodos, projects]);

  return {
    allTodos, projects, loading, error, dateTodos, timeSlotGroups, projectGroups,
    selectedDate, setSelectedDate, refresh, toggle, create, update, remove, postpone,
  };
}
