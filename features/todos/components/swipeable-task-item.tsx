"use client";

import { useRef, useCallback, useState, useEffect } from "react";
import { Clock, Trash2, Check } from "lucide-react";
import type { TodoDTO } from "../lib/todo-types";
import { TaskItem } from "./task-item";
import { hapticsImpactLight, hapticsNotifySuccess, hapticsNotifyWarning } from "@/shared/lib/haptics";

const LEFT_THRESHOLD = 60;   // 左滑吸附阈值
const RIGHT_THRESHOLD = 80;  // 右滑完成阈值
const ACTION_WIDTH = 120;    // 左滑操作区宽度

interface SwipeableTaskItemProps {
  todo: TodoDTO;
  onToggle: (id: string) => void | Promise<boolean>;
  onPress?: (todo: TodoDTO) => void;
  showStartTime?: boolean;
  onPostpone: (id: string) => void;
  onRemove: (id: string) => void;
  /** 当前打开的卡片 ID，用于互斥关闭 */
  openId: string | null;
  onOpenChange: (id: string | null) => void;
}

type Phase = "idle" | "swiping" | "open";

function findTouch(touches: TouchList, id: number) {
  return Array.from(touches).find((touch) => touch.identifier === id);
}

export function SwipeableTaskItem({
  todo,
  onToggle,
  onPress,
  showStartTime,
  onPostpone,
  onRemove,
  openId,
  onOpenChange,
}: SwipeableTaskItemProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [offsetX, setOffsetX] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [transitioning, setTransitioning] = useState(false);

  const touchRef = useRef<{
    id: number;
    startX: number;
    startY: number;
    startedOpen: boolean;
    offset: number;
    locked: "h" | "v" | null;
    hapticFired: boolean;
  } | null>(null);

  const restingOpenRef = useRef(false);
  // 使用 ref 保持回调最新值，避免 useEffect 频繁重绑
  const actionsRef = useRef({ done: todo.done, onToggle, onOpenChange });
  actionsRef.current = { done: todo.done, onToggle, onOpenChange };

  // 互斥：其他卡片打开时关闭自己
  useEffect(() => {
    if (openId !== todo.id && (phase === "open" || touchRef.current?.startedOpen)) {
      touchRef.current = null;
      restingOpenRef.current = false;
      setTransitioning(true);
      setOffsetX(0);
      setPhase("idle");
    }
  }, [openId, todo.id, phase]);

  // 原生 touch 事件注册（non-passive，允许 preventDefault）
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;

    const onStart = (e: TouchEvent) => {
      if (touchRef.current) return;
      const touch = e.changedTouches[0];
      if (!touch) return;
      const startedOpen = restingOpenRef.current;
      touchRef.current = {
        id: touch.identifier,
        startX: touch.clientX,
        startY: touch.clientY,
        startedOpen,
        offset: startedOpen ? -ACTION_WIDTH : 0,
        locked: null,
        hapticFired: false,
      };
    };

    const restore = () => {
      const t = touchRef.current;
      touchRef.current = null;
      if (!t || t.locked !== "h") return;
      setTransitioning(true);
      setOffsetX(t.startedOpen ? -ACTION_WIDTH : 0);
      setPhase(t.startedOpen ? "open" : "idle");
    };

    const onCancel = (e: TouchEvent) => {
      const t = touchRef.current;
      if (t && (findTouch(e.changedTouches, t.id) || !findTouch(e.touches, t.id))) restore();
    };

    const onMove = (e: TouchEvent) => {
      const t = touchRef.current;
      if (!t) return;
      const touch = findTouch(e.touches, t.id);
      if (!touch) {
        restore();
        return;
      }

      const dx = touch.clientX - t.startX;
      const dy = touch.clientY - t.startY;
      if (!t.locked && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
        t.locked = Math.abs(dx) > Math.abs(dy) ? "h" : "v";
      }
      if (t.locked !== "h") return;

      e.preventDefault();
      setTransitioning(false);

      let rawOffset = (t.startedOpen ? -ACTION_WIDTH : 0) + dx;

      if (rawOffset > 0 && (actionsRef.current.done || t.startedOpen)) rawOffset = 0;
      if (rawOffset > RIGHT_THRESHOLD * 1.5) rawOffset = RIGHT_THRESHOLD * 1.5;
      if (rawOffset < -ACTION_WIDTH * 1.2) rawOffset = -ACTION_WIDTH * 1.2;

      if (!t.hapticFired) {
        if (rawOffset < -LEFT_THRESHOLD || rawOffset > RIGHT_THRESHOLD) {
          t.hapticFired = true;
          void hapticsImpactLight();
        }
      }

      t.offset = rawOffset;
      setOffsetX(rawOffset);
      setPhase("swiping");
    };

    const onEnd = (e: TouchEvent) => {
      const t = touchRef.current;
      if (!t) return;
      if (!findTouch(e.changedTouches, t.id)) {
        if (!findTouch(e.touches, t.id)) restore();
        return;
      }
      touchRef.current = null;
      if (t.locked !== "h") return;

      setTransitioning(true);
      const cur = t.offset;
      const { done, onToggle, onOpenChange } = actionsRef.current;
      restingOpenRef.current = cur < -LEFT_THRESHOLD;

      if (cur > RIGHT_THRESHOLD && !done) {
        setOffsetX(0);
        setPhase("idle");
        onOpenChange(null);
        const result = onToggle(todo.id);
        if (result) {
          void result.then((succeeded) => {
            if (succeeded) void hapticsNotifySuccess();
          });
        } else {
          void hapticsNotifySuccess();
        }
      } else if (cur < -LEFT_THRESHOLD) {
        setOffsetX(-ACTION_WIDTH);
        setPhase("open");
        onOpenChange(todo.id);
      } else {
        setOffsetX(0);
        setPhase("idle");
        if (t.startedOpen) onOpenChange(null);
      }
    };

    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onCancel, { passive: true });

    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onCancel);
      touchRef.current = null;
    };
  }, [todo.id]);

  const handlePostpone = useCallback(() => {
    restingOpenRef.current = false;
    setTransitioning(true);
    setOffsetX(0);
    setPhase("idle");
    onOpenChange(null);
    onPostpone(todo.id);
  }, [todo.id, onPostpone, onOpenChange]);

  const handleRemove = useCallback(() => {
    void hapticsNotifyWarning();
    restingOpenRef.current = false;
    setTransitioning(true);
    setOffsetX(0);
    setPhase("idle");
    onOpenChange(null);
    onRemove(todo.id);
  }, [todo.id, onRemove, onOpenChange]);

  // 右滑完成区域的透明度
  const rightReveal = Math.min(1, Math.max(0, offsetX / RIGHT_THRESHOLD));
  // 左滑操作区的透明度
  const leftReveal = Math.min(1, Math.max(0, -offsetX / LEFT_THRESHOLD));

  return (
    <div
      ref={containerRef}
      className="relative overflow-hidden rounded-xl"
      data-testid="swipeable-task-item"
    >
      {/* 右滑完成底层（绿色） */}
      <div
        className="absolute inset-0 flex items-center px-4 bg-emerald-500 dark:bg-emerald-600 rounded-xl"
        style={{ opacity: rightReveal }}
      >
        <Check className="h-6 w-6 text-white" />
        <span className="ml-2 text-sm font-medium text-white">完成</span>
      </div>

      {/* 左滑操作底层 */}
      <div
        className="absolute inset-y-0 right-0 flex items-stretch rounded-r-xl"
        style={{ width: ACTION_WIDTH, opacity: leftReveal }}
      >
        <button
          onClick={handlePostpone}
          className="flex flex-1 flex-col items-center justify-center bg-amber-500 dark:bg-amber-500 text-white text-xs gap-1"
        >
          <Clock className="h-4 w-4" />
          推迟
        </button>
        <button
          onClick={handleRemove}
          className="flex flex-1 flex-col items-center justify-center bg-red-500 dark:bg-red-500 text-white text-xs gap-1 rounded-r-xl"
        >
          <Trash2 className="h-4 w-4" />
          删除
        </button>
      </div>

      {/* 前景卡片 */}
      <div
        ref={cardRef}
        style={{
          transform: `translateX(${offsetX}px)`,
          transition: transitioning ? "transform 0.25s ease-out" : "none",
        }}
        onTransitionEnd={() => setTransitioning(false)}
      >
        <TaskItem todo={todo} onToggle={onToggle} onPress={onPress} showStartTime={showStartTime} />
      </div>
    </div>
  );
}
