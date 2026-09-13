"use client";

import { useState, useEffect, useCallback } from "react";
import { api } from "@/shared/lib/api";

export interface AppNotification {
  id: string;
  type:
    | "morning_briefing"
    | "todo_nudge"
    | "evening_summary"
    | "relay_reminder"
    | "cognitive_alert"
    | "feedback_fixed";
  title: string;
  body: string;
  read: boolean;
  timestamp: string;
}

const STORAGE_KEY = "v2note:notifications";

function loadNotifications(): AppNotification[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveNotifications(items: AppNotification[]) {
  // 只保留最近 100 条
  const trimmed = items.slice(0, 100);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
}

/** 服务端通知行 → AppNotification（type 做宽松转换，未知类型由 UI 层降级渲染） */
function fromServerRow(n: {
  id: string;
  type: string;
  title: string | null;
  body: string | null;
  read: boolean;
  created_at: string;
}): AppNotification {
  return {
    id: n.id,
    type: n.type as AppNotification["type"],
    title: n.title ?? "",
    body: n.body ?? "",
    read: n.read,
    timestamp: n.created_at,
  };
}

export function useNotifications() {
  const [notifications, setNotifications] = useState<AppNotification[]>([]);

  useEffect(() => {
    setNotifications(loadNotifications());

    // 拉取服务端通知（离线期间落下的，如 feedback_fixed 回访），与本地按 id 合并；
    // 本地已有条目保留本地已读状态
    api
      .get<{ notifications: any[] }>("/api/v1/notifications")
      .then((res) => {
        setNotifications((prev) => {
          const known = new Set(prev.map((n) => n.id));
          const incoming = (res?.notifications ?? [])
            .filter((n) => n && n.id && !known.has(n.id))
            .map(fromServerRow);
          if (incoming.length === 0) return prev;
          const next = [...prev, ...incoming].sort(
            (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
          );
          saveNotifications(next);
          return next;
        });
      })
      .catch(() => {
        // 离线/未登录容忍：保留本地数据
      });

    // 监听 gateway 推送的通知事件
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        type: AppNotification["type"];
        title: string;
        body: string;
      } | undefined;
      if (!detail) return;

      const item: AppNotification = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: detail.type,
        title: detail.title,
        body: detail.body,
        read: false,
        timestamp: new Date().toISOString(),
      };

      setNotifications((prev) => {
        const next = [item, ...prev];
        saveNotifications(next);
        return next;
      });
    };

    window.addEventListener("v2note:notification", handler);
    return () => window.removeEventListener("v2note:notification", handler);
  }, []);

  const markRead = useCallback((id: string) => {
    setNotifications((prev) => {
      const next = prev.map((n) =>
        n.id === id ? { ...n, read: true } : n,
      );
      saveNotifications(next);
      return next;
    });
  }, []);

  const markAllRead = useCallback(() => {
    setNotifications((prev) => {
      const next = prev.map((n) => ({ ...n, read: true }));
      saveNotifications(next);
      return next;
    });
  }, []);

  const unreadCount = notifications.filter((n) => !n.read).length;

  return { notifications, unreadCount, markRead, markAllRead };
}
