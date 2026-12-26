"use client";

import { useMemo, useState, useRef, useCallback, useEffect, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MapPin, Clock, Trash2, X, CheckCircle2, Mic, Paperclip, MoreVertical, Pencil, Copy, RotateCcw, AlertTriangle, HardDrive, Bot, Globe, Quote, ChevronUp, ChevronRight, FileText, Image as ImageIcon, Save } from "lucide-react";
import { useVirtualList } from "@/shared/hooks/use-virtual-list";
import { cn } from "@/lib/utils";
import { useNotes } from "@/features/notes/hooks/use-notes";
import { useNoteDetail } from "@/features/notes/hooks/use-note-detail";
import { usePendingCaptures } from "@/features/notes/hooks/use-pending-captures";
import { CapturePlaceholderCard } from "./capture-placeholder-card";
import { useCachedImage } from "@/features/notes/hooks/use-cached-image";
import { MiniAudioPlayer } from "./mini-audio-player";
import { fabNotify } from "@/shared/lib/fab-notify";
import { getAudioByRecordId, deleteAudio, addWavHeader, type PendingAudio } from "@/features/recording/lib/audio-cache";
import { retryRecordAudio, deleteRecords } from "@/shared/lib/api/records";
import type { NoteItem } from "@/shared/lib/types";
import { useConfirmDialog } from "@/shared/components/confirm-dialog";
import { InsightCard } from "./insight-card";
import { MarkdownContent } from "@/shared/components/markdown-content";
import { api } from "@/shared/lib/api";
import { fetchTopics } from "@/shared/lib/api/topics";
import { calendarDateParts, parseCalendarDate, timestampToLocalCalendarDate } from "@/shared/lib/calendar-date";

interface NotesTimelineProps {
  filter?: string;
  notebook?: string | null;
  wikiPageFilter?: string | null;
  onOpenChat?: (initial?: string) => void;
  onOpenOverlay?: (name: string) => void;
  /** 注册刷新函数，供父组件调用（下拉刷新） */
  onRegisterRefresh?: (fn: () => Promise<boolean>) => void;
  /**
   * fix-virtual-scroll-blocks-main: 外部滚动容器引用（一般是父级 <main>）。
   * 若提供 → 虚拟列表使用该元素作为 scroll element + 计算 scrollMargin。
   * 若不提供 → 回退到组件内部 wrap div（向后兼容）。
   */
  scrollContainerRef?: RefObject<HTMLElement | null>;
}

interface DayGroup {
  date: string;
  day: number;
  monthWeekday: string;
  notes: NoteItem[];
}

/** 虚拟滚动的扁平行类型：日期头 或 笔记卡片 或 洞察卡片 */
type FlatRow =
  | { type: "day-header"; day: number; monthWeekday: string }
  | { type: "note-card"; note: NoteItem; cardIndex: number }
  | { type: "insight"; };

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

function parseDayGroup(d: Date): { day: number; monthWeekday: string } {
  const { month, day, weekday } = calendarDateParts(d);
  return { day, monthWeekday: `${month}月 周${WEEKDAYS[weekday]}` };
}

export function NotesTimeline({ filter, notebook, wikiPageFilter, onOpenChat, onOpenOverlay, onRegisterRefresh, scrollContainerRef }: NotesTimelineProps) {
  const { notes, loading, deleteNotes, updateNote, refetch, refresh, autoRefreshPaused } = useNotes(notebook, wikiPageFilter);

  // fix-timeline-capture-placeholder: 本地未同步的日记捕获 → 时间线顶部占位卡片。
  // 本地条目无归属，不参与 wikiPageFilter/notebook 筛选，在任意筛选态下均显示。
  const { pending: pendingCaptures, retry: retryCapture, remove: removeCapture } = usePendingCaptures();
  const pendingRegion =
    pendingCaptures.length > 0 ? (
      <div data-testid="pending-captures" className="px-4 pt-3 space-y-3">
        {pendingCaptures.map((c) => (
          <CapturePlaceholderCard
            key={c.localId}
            capture={c}
            onRetry={() => retryCapture(c.localId)}
            onDelete={() => removeCapture(c.localId)}
          />
        ))}
      </div>
    ) : null;

  // 注册刷新函数供父组件调用（下拉刷新）
  // spec: fix-oss-image-traffic-storm.md 场景 4 —— 下拉重置轮询计数
  useEffect(() => {
    onRegisterRefresh?.(() => refresh());
  }, [onRegisterRefresh, refresh]);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);

  // Insight card: 「路路发现」改用知识页（topic）热度数据，取记录数最多的知识页
  // （替代已废弃的 stats.top_clusters；fix-cluster-frontend-removal）
  const [insightText, setInsightText] = useState<string | null>(null);
  useEffect(() => {
    fetchTopics()
      .then((topics) => {
        if (!topics || topics.length === 0) return;
        const top = [...topics].sort(
          (a, b) => (b.recordCount ?? 0) - (a.recordCount ?? 0),
        )[0];
        if (top && top.recordCount > 0) {
          setInsightText(
            `你最近在关注「${top.title}」，共 ${top.recordCount} 条相关想法`,
          );
        }
      })
      .catch(() => { /* non-critical */ });
  }, []);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const enterSelectionMode = useCallback((id: string) => {
    setSelectionMode(true);
    setSelectedIds(new Set([id]));
  }, []);

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, []);

  const handleDelete = useCallback(async () => {
    if (selectedIds.size === 0) return;
    setDeleting(true);
    await deleteNotes(Array.from(selectedIds));
    setDeleting(false);
    exitSelectionMode();
  }, [selectedIds, deleteNotes, exitSelectionMode]);

  const groups = useMemo(() => {
    let filtered = notes;
    if (filter && filter !== "全部") {
      filtered = filtered.filter((n) => n.tags.includes(filter));
    }
    // wikiPageFilter 已在 useNotes 中通过后端过滤，前端不再额外过滤

    const map = new Map<string, NoteItem[]>();
    for (const note of filtered) {
      const date = timestampToLocalCalendarDate(note.created_at);
      if (!date) continue;
      if (!map.has(date)) map.set(date, []);
      map.get(date)!.push(note);
    }

    const groups: DayGroup[] = [];
    for (const [date, dayNotes] of map) {
      const parsed = parseCalendarDate(date);
      if (!parsed) continue;
      const { day, monthWeekday } = parseDayGroup(parsed);
      groups.push({
        date,
        day,
        monthWeekday,
        notes: dayNotes.sort(
          (a, b) =>
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
        ),
      });
    }
    return groups.sort((a, b) => b.date.localeCompare(a.date));
  }, [notes, filter]);

  // 将 day-grouped 数据扁平化为虚拟滚动行
  const flatRows = useMemo<FlatRow[]>(() => {
    const rows: FlatRow[] = [];
    let cardIdx = 0;
    groups.forEach((group, groupIdx) => {
      // 日期头
      rows.push({ type: "day-header", day: group.day, monthWeekday: group.monthWeekday });
      // 笔记卡片
      for (const note of group.notes) {
        rows.push({ type: "note-card", note, cardIndex: cardIdx++ });
      }
      // 第一个日期组后插入 insight 卡片（如果有）
      if (groupIdx === 0 && insightText) {
        rows.push({ type: "insight" });
      }
    });
    return rows;
  }, [groups, insightText]);

  // 虚拟滚动容器 ref — 内层 wrap div（虚拟项的位置锚点）
  const virtualParentRef = useRef<HTMLDivElement>(null);

  // fix-virtual-scroll-blocks-main: 虚拟列表必须绑到真正滚动的元素
  // 优先使用外部传入的 scroll container (main)，回退到内部 wrap div（向后兼容）
  const effectiveScrollRef = scrollContainerRef ?? virtualParentRef;

  // scrollMargin = virtualParentRef 相对 effectiveScrollRef 的 offsetTop
  // 当 scroll element 是外层 main、虚拟项渲染在内层 wrap 时，
  // virtualizer 需要这个偏移正确计算可见 window 范围。
  const [scrollMargin, setScrollMargin] = useState(0);
  useEffect(() => {
    if (scrollContainerRef === undefined) return;
    const measure = () => {
      const inner = virtualParentRef.current;
      const outer = scrollContainerRef.current;
      if (!inner || !outer) return;
      // 计算 inner 相对 outer 的 offsetTop（含所有 offsetParent 链）
      let top = 0;
      let cur: HTMLElement | null = inner;
      while (cur && cur !== outer) {
        top += cur.offsetTop;
        cur = cur.offsetParent as HTMLElement | null;
      }
      setScrollMargin(top);
    };
    measure();
    // viewport / 内容变化时重新测量
    const ro = new ResizeObserver(measure);
    if (virtualParentRef.current) ro.observe(virtualParentRef.current);
    if (scrollContainerRef.current) ro.observe(scrollContainerRef.current);
    return () => ro.disconnect();
  }, [scrollContainerRef]);

  const { virtualItems, totalSize, measureElement } = useVirtualList({
    count: flatRows.length,
    estimateSize: 120,
    // fix-virtual-scroll-blocks-main 后续：原 overscan=3 在真实手指 flick 时
    // virtualizer 跟不上 native 滚动 → 用户看到 ~3s 空白才追上。
    // 提高到 15 → 预渲染 ~1800px (≈ 2 屏) buffer，覆盖典型 flick 距离。
    overscan: 15,
    parentRef: effectiveScrollRef,
    scrollMargin,
    enabled: flatRows.length > 0,
  });

  if (loading) {
    return (
      <>
        {pendingRegion}
      <div className="px-4 space-y-6 pt-4">
        {[1, 2, 3].map((i) => (
          <div
            key={i}
            className="rounded-2xl p-5 bg-card shadow-sm"
            style={{ animationDelay: `${i * 100}ms` }}
          >
            <div className="h-2.5 animate-shimmer rounded w-20 mb-4" />
            <div className="h-3 animate-shimmer rounded w-full mb-2.5" />
            <div className="h-3 animate-shimmer rounded w-4/5 mb-2.5" style={{ animationDelay: "0.15s" }} />
            <div className="h-3 animate-shimmer rounded w-2/3" style={{ animationDelay: "0.3s" }} />
          </div>
        ))}
      </div>
      </>
    );
  }

  if (groups.length === 0) {
    // 无服务端日记但存在本地待同步条目 → 只渲染占位区，不显示空态插画
    if (pendingRegion) {
      return <>{pendingRegion}</>;
    }
    return (
      <div className="flex flex-col items-center justify-center py-24 px-8">
        {/* Animated waveform illustration */}
        <div className="relative w-40 h-20 mb-6">
          <div className="absolute inset-0 rounded-3xl bg-gradient-to-br from-primary/8 via-accent/5 to-primary/3" />
          <div className="absolute inset-0 flex items-center justify-center gap-[3px]">
            {Array.from({ length: 16 }).map((_, i) => (
              <div
                key={i}
                className="w-[3px] rounded-full bg-primary/25 animate-waveform"
                style={{
                  height: "12px",
                  animationDelay: `${i * 0.12}s`,
                  animationDuration: `${1.2 + Math.sin(i) * 0.4}s`,
                }}
              />
            ))}
          </div>
        </div>
        <p className="text-base font-display font-semibold text-foreground/80 mb-1.5">
          开始你的第一条记录
        </p>
        <p className="text-sm text-muted-foreground/60 text-center leading-relaxed">
          点击下方麦克风，用语音捕捉想法
        </p>
      </div>
    );
  }

  return (
    <>
      {/* fix-timeline-capture-placeholder: 占位区在虚拟列表容器之前的普通 DOM，不卷入虚拟化 */}
      {pendingRegion}
      <div ref={virtualParentRef} className="px-4 pt-2 pb-28">
        {autoRefreshPaused && (
          <div
            data-testid="auto-refresh-paused"
            className="mx-1 mb-3 rounded-xl bg-amber-50 text-amber-900 text-xs px-3 py-2 border border-amber-200"
          >
            自动刷新已暂停，下拉可恢复
          </div>
        )}
        {/* 虚拟滚动内容容器 */}
        <div
          data-testid="virtual-list-inner"
          style={{
            height: `${totalSize}px`,
            width: "100%",
            position: "relative",
          }}
        >
          {virtualItems.map((virtualRow) => {
            const row = flatRows[virtualRow.index];
            if (!row) return null;

            return (
              <div
                key={virtualRow.index}
                ref={measureElement}
                data-index={virtualRow.index}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${virtualRow.start}px)`,
                }}
              >
                {row.type === "day-header" && (
                  <div className="flex items-baseline gap-2 py-3 mt-4">
                    <span className="text-4xl font-serif-display text-foreground/80 leading-none tabular-nums">
                      {row.day}
                    </span>
                    <span className="text-xs text-muted-foreground/60 tracking-wide">
                      {row.monthWeekday}
                    </span>
                  </div>
                )}
                {row.type === "note-card" && (
                  <div className="py-3">
                    <TimelineCard
                      note={row.note}
                      index={row.cardIndex}
                      selectionMode={selectionMode}
                      selected={selectedIds.has(row.note.id)}
                      onToggleSelect={() => toggleSelect(row.note.id)}
                      onLongPress={() => enterSelectionMode(row.note.id)}
                      onDelete={() => deleteNotes([row.note.id])}
                      onUpdate={(fields) => updateNote(row.note.id, fields)}
                    />
                  </div>
                )}
                {row.type === "insight" && (
                  <div className="mt-6">
                    <InsightCard
                      text={insightText!}
                      onDetail={onOpenChat ? () => onOpenChat(`路路发现：${insightText}`) : undefined}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Selection toolbar */}
      {selectionMode && (
        <div className="fixed left-0 right-0 z-40 bg-background/95 backdrop-blur-xl border-t border-border pb-safe" style={{ bottom: "var(--kb-offset, 0px)", transition: "bottom 150ms ease-out" }}>
          <div className="max-w-lg mx-auto flex items-center justify-between px-4 py-3">
            <button
              type="button"
              onClick={exitSelectionMode}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg hover:bg-secondary/60 transition-colors"
            >
              <X className="w-4 h-4" />
              <span className="text-sm">取消</span>
            </button>
            <span className="text-sm text-muted-foreground">
              已选择 {selectedIds.size} 条
            </span>
            <button
              type="button"
              onClick={handleDelete}
              disabled={selectedIds.size === 0 || deleting}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors disabled:opacity-50"
            >
              <Trash2 className="w-4 h-4" />
              <span className="text-sm">{deleting ? "删除中..." : "删除"}</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
}

const LONG_PRESS_MS = 500;

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = (seconds % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function TimelineCard({
  note,
  index,
  selectionMode,
  selected,
  onToggleSelect,
  onLongPress,
  onDelete,
  onUpdate,
}: {
  note: NoteItem;
  index: number;
  selectionMode: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  onLongPress?: () => void;
  onDelete: () => void;
  onUpdate: (fields: { short_summary: string }) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  // 原文展开状态（录音/附件卡片内的原文面板）
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  // expanded 或 transcriptOpen 时都需要加载 detail
  const { detail, loading: detailLoading } = useNoteDetail((expanded || transcriptOpen) ? note.id : null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggered = useRef(false);
  const { confirm, ConfirmDialog } = useConfirmDialog();

  // Menu & edit state
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState("");

  // Related records (lazy load on expand)
  const [relatedRecords, setRelatedRecords] = useState<Array<{
    record_id: string; short_summary: string; relation: string;
  }> | null>(null);
  const relatedFetched = useRef(false);

  // 图片查看器 & 长按菜单 & 加载失败
  const [imageViewerOpen, setImageViewerOpen] = useState(false);
  const [imageMenuOpen, setImageMenuOpen] = useState(false);
  const [imgLoadFailed, setImgLoadFailed] = useState(false);
  const imgTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 编辑 textarea 自适应高度，CSS max-h-[50vh] 控制上限（键盘弹起时自动缩小）
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);
  const resizeTextarea = useCallback(() => {
    const el = editTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  // editing 变为 true 后，等 DOM 渲染完成再自适应高度
  useEffect(() => {
    if (editing) {
      requestAnimationFrame(resizeTextarea);
    }
  }, [editing, resizeTextarea]);

  // 检测正文是否被 line-clamp 截断
  const contentRef = useRef<HTMLDivElement>(null);
  const [isClamped, setIsClamped] = useState(false);
  const canExpandRef = useRef(false);
  useEffect(() => {
    const el = contentRef.current;
    if (!el || expanded) return;
    setIsClamped(el.scrollHeight > el.clientHeight + 2);
  }, [note.short_summary, note.title, expanded]);

  // 清理图片长按 timer
  useEffect(() => {
    return () => { if (imgTimerRef.current) clearTimeout(imgTimerRef.current); };
  }, []);

  useEffect(() => {
    if (!expanded || relatedFetched.current) return;
    relatedFetched.current = true;
    api.get<{ related: Array<{ record_id: string; short_summary: string; relation: string }> }>(
      `/api/v1/records/${note.id}/related`,
    ).then((data) => {
      if (data.related?.length > 0) setRelatedRecords(data.related);
    }).catch(() => { /* non-critical */ });
  }, [expanded, note.id]);

  const handlePointerDown = useCallback(() => {
    longPressTriggered.current = false;
    timerRef.current = setTimeout(() => {
      longPressTriggered.current = true;
      onLongPress?.();
    }, LONG_PRESS_MS);
  }, [onLongPress]);

  const handlePointerUp = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!longPressTriggered.current) {
      if (selectionMode) {
        onToggleSelect();
      } else if (canExpandRef.current) {
        setExpanded((prev) => !prev);
      }
    }
  }, [selectionMode, onToggleSelect]);

  const handlePointerLeave = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const handleStartEdit = useCallback(() => {
    setEditText(note.short_summary || note.title);
    setEditing(true);
    setMenuPos(null);
  }, [note.short_summary, note.title]);

  const handleSaveEdit = useCallback(() => {
    if (editText.trim()) {
      onUpdate({ short_summary: editText.trim() });
    }
    setEditing(false);
  }, [editText, onUpdate]);

  const handleCopy = useCallback(() => {
    const text = note.short_summary || note.title;
    navigator.clipboard.writeText(text).then(() => fabNotify.info("已复制"));
    setMenuPos(null);
  }, [note.short_summary, note.title]);

  const handleDeleteSingle = useCallback(async () => {
    setMenuPos(null);
    const ok = await confirm({ description: "确定删除这条记录？", confirmText: "删除", destructive: true });
    if (ok) onDelete();
  }, [onDelete, confirm]);

  // pending_retry: 录音未处理，显示播放条+重试按钮
  const [retrying, setRetrying] = useState(false);
  const [localCache, setLocalCache] = useState<PendingAudio | null>(null);
  const localCacheFetched = useRef(false);

  // 检查是否有本地缓存（pending_retry 时立即查，展开时也查）
  useEffect(() => {
    if (localCacheFetched.current) return;
    if (note.status === "pending_retry" || expanded) {
      localCacheFetched.current = true;
      getAudioByRecordId(note.id).then((cache) => {
        if (cache) setLocalCache(cache);
      }).catch(() => {});
    }
  }, [note.id, note.status, expanded]);

  const handleRetry = useCallback(async () => {
    if (!localCache || retrying) return;
    setRetrying(true);
    try {
      const wavData = addWavHeader(localCache.pcmData);
      await retryRecordAudio(note.id, wavData);
      fabNotify.success("重试成功，正在处理");
      // 会通过 process.result WS 消息刷新
    } catch (err: any) {
      fabNotify.error("重试失败: " + (err.message || "请检查网络"));
    } finally {
      setRetrying(false);
    }
  }, [localCache, retrying, note.id]);

  const handleDeleteLocalAudio = useCallback(async () => {
    if (!localCache) return;
    if (note.status === "pending_retry") {
      // 未处理的录音：确认后删除缓存+record
      const ok = await confirm({ description: "该录音尚未处理，删除后无法恢复，确定？", confirmText: "删除", destructive: true });
      if (!ok) return;
      try {
        await deleteAudio(localCache.id);
        await deleteRecords([note.id]);
        onDelete();
        fabNotify.info("已删除");
      } catch {
        fabNotify.error("删除失败");
      }
    } else {
      // 已处理的录音：仅删缓存
      try {
        await deleteAudio(localCache.id);
        setLocalCache(null);
        fabNotify.info("本地录音已清除");
      } catch {
        fabNotify.error("清除失败");
      }
    }
    setMenuPos(null);
  }, [localCache, note.id, note.status, onDelete]);

  // fix-timeline-card-hook-order: useCachedImage 必须在所有 early return 之前调用，
  // 否则 status 在 failed/pending_retry/processing/completed 之间切换时
  // hook 数量变化，React 抛 "Rendered fewer hooks than expected" 错误。
  // isImage/isFile 纯计算（无 hook）也提到这里，因为 useCachedImage 依赖 isImage。
  const isImage = note.source === "image" || (note.file_url != null && (
    note.file_url.startsWith("data:image/") ||
    /\.(jpg|jpeg|png|gif|webp|bmp|svg)(\?|$)/i.test(note.file_url)
  ));
  const isFile = !!(note.file_url && !isImage);

  // 图片本地缓存（IndexedDB v2note-image-cache）
  // spec: fix-oss-image-traffic-storm.md 场景 7/8 — 避免签名 URL 轮换导致重复下载，支持离线可见
  const cachedImage = useCachedImage(
    isImage ? note.id : null,
    isImage ? note.file_url : null,
  );
  // loading 或 failed 期间不 fallback 到 OSS URL，否则 <img src> 会绕过缓存直接 fetch
  const displaySrc = (cachedImage.loading || cachedImage.failed) ? null : (cachedImage.src ?? null);

  // spec: fix-oss-image-traffic-storm.md 场景 3 — 后端清扫将卡住的 uploading 置 failed
  // 前端展示"上传失败"+ 重试入口；覆盖 pending_retry 之外的 failed 情况
  if (note.status === "failed") {
    return (
      <div
        data-testid="upload-failed-card"
        className="rounded-2xl p-5 bg-card shadow-sm border border-red-200/60 animate-card-enter"
        style={{ animationDelay: `${index * 60}ms` }}
      >
        <div className="flex items-center gap-2 mb-2">
          <AlertTriangle className="w-4 h-4 text-destructive" />
          <span className="text-sm text-destructive font-medium">上传失败</span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => onDelete()}
            className="text-[11px] text-muted-foreground hover:text-destructive transition-colors"
          >
            删除
          </button>
        </div>
        <div className="flex items-center gap-1.5 text-muted-foreground/60">
          <Clock className="w-3 h-3" />
          <span className="text-[11px] font-mono tabular-nums">{note.time}</span>
        </div>
      </div>
    );
  }

  if (note.status === "pending_retry") {
    return (
      <>
        <div
          className="rounded-2xl p-5 bg-card shadow-sm border border-orange-200/50 animate-card-enter"
          style={{ animationDelay: `${index * 60}ms` }}
        >
          <div className="flex items-center gap-2 mb-3">
            <AlertTriangle className="w-4 h-4 text-orange-500" />
            <span className="text-sm text-orange-600 font-medium">录音未处理</span>
            <span className="flex-1" />
            <button
              type="button"
              onClick={handleRetry}
              disabled={retrying || !localCache}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium disabled:opacity-50 transition-opacity"
            >
              {retrying ? (
                <div className="w-3.5 h-3.5 rounded-full border-2 border-primary-foreground/30 border-t-primary-foreground animate-spin" />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
              {retrying ? "重试中..." : "重试"}
            </button>
          </div>
          {localCache && (
            <MiniAudioPlayer recordId={note.id} localPcmData={localCache.pcmData} />
          )}
          <div className="flex items-center gap-1.5 mt-3 text-muted-foreground/60">
            <Clock className="w-3 h-3" />
            <span className="text-[11px] font-mono tabular-nums">{note.time}</span>
            {note.duration_seconds != null && note.duration_seconds > 0 && (
              <>
                <span>·</span>
                <Mic className="w-3 h-3" />
                <span className="text-[11px]">{formatDuration(note.duration_seconds)}</span>
              </>
            )}
            <span className="flex-1" />
            <button
              type="button"
              onClick={handleDeleteLocalAudio}
              className="text-[11px] text-destructive/60 hover:text-destructive transition-colors"
            >
              删除
            </button>
          </div>
        </div>
        <ConfirmDialog />
      </>
    );
  }

  // Only show skeleton if still processing AND no content available yet
  const hasContent = !!(note.short_summary || note.title !== "处理中...");
  const isProcessing = note.status !== "completed" && note.status !== "error" && !hasContent;

  if (isProcessing) {
    return (
      <div
        className="rounded-2xl p-5 bg-card shadow-sm animate-card-enter"
        style={{ animationDelay: `${index * 60}ms` }}
      >
        <div className="flex items-center gap-2 mb-3">
          <div className="w-4 h-4 rounded-full border-2 border-primary/30 border-t-primary animate-spin" />
          <span className="text-sm text-foreground/60">AI 处理中...</span>
        </div>
        <div className="space-y-2.5">
          <div className="h-3 animate-shimmer rounded w-3/4" />
          <div className="h-3 animate-shimmer rounded w-full" style={{ animationDelay: "0.1s" }} />
          <div className="h-3 animate-shimmer rounded w-2/3" style={{ animationDelay: "0.2s" }} />
        </div>
        <div className="flex items-center gap-1 mt-3 text-muted-foreground/60">
          <Clock className="w-3 h-3" />
          <span className="text-[11px] font-mono tabular-nums">{note.time}</span>
        </div>
      </div>
    );
  }

  // 判断来源类型 & 左边框颜色（spec 110 场景 9.6.1）
  const isVoice = !!(note.audio_path || (note.duration_seconds != null && note.duration_seconds > 0));
  const sourceBorderColor = isVoice
    ? "hsl(var(--domain-health-fg))"
    : note.source_type === "ai_diary"
      ? "hsl(var(--primary))"
      : note.source_type === "material"
        ? "hsl(var(--muted-foreground))"
        : null;
  // 只有正文被截断时才支持卡片body点击展开
  // 录音/附件/图片的展开由"原文"按钮独立处理（setExpanded(true)）
  const canExpand = isClamped;
  canExpandRef.current = canExpand;

  return (
    <div
      data-testid="timeline-card"
      role="button"
      tabIndex={0}
      onPointerDown={!expanded ? handlePointerDown : undefined}
      onPointerUp={!expanded ? handlePointerUp : undefined}
      onPointerLeave={!expanded ? handlePointerLeave : undefined}
      className={cn(
        "w-full rounded-2xl p-5 text-left transition-all duration-200 select-none",
        !expanded && "hover:shadow-md active:scale-[0.98]",
        "bg-card shadow-sm",
        "animate-card-enter",
        selected && "ring-2 ring-primary bg-primary/5",
        sourceBorderColor && "border-l-[3px]",
      )}
      style={{
        animationDelay: `${index * 60}ms`,
        ...(sourceBorderColor ? { borderLeftColor: sourceBorderColor } : {}),
      }}
    >
      <div className="flex gap-3">
        {/* Selection checkbox */}
        {selectionMode && (
          <div className="flex items-start pt-0.5 shrink-0">
            <CheckCircle2
              className={cn(
                "w-5 h-5 transition-colors",
                selected ? "text-primary" : "text-muted-foreground/40",
              )}
            />
          </div>
        )}

        <div className="flex-1 min-w-0">
          {/* Meta row: time · duration/type · location · tags + menu button */}
          <div className="flex items-start gap-1.5 mb-2">
            <div className="flex-1 min-w-0 flex items-center gap-1.5 text-[11px] text-muted-foreground/70 flex-wrap">
              <span className="font-mono tabular-nums">{note.time}</span>
              {(note.source === "chat" || note.source === "chat_tool") ? (
                <>
                  <span>·</span>
                  <Bot className="w-3 h-3 text-primary/70" />
                  <span>AI</span>
                </>
              ) : isFile ? (
                <>
                  <span>·</span>
                  <Paperclip className="w-3 h-3" />
                  <span className="truncate max-w-[80px]">{note.file_name || "附件"}</span>
                </>
              ) : isImage ? (
                <>
                  <span>·</span>
                  <ImageIcon className="w-3 h-3 text-blue-500/70" />
                  <span>图片</span>
                </>
              ) : note.source === "url" ? (
                <>
                  <span>·</span>
                  <Globe className="w-3 h-3 text-blue-500/70" />
                  <span>网页</span>
                </>
              ) : note.source_type === "material" ? (
                <>
                  <span>·</span>
                  <Quote className="w-3 h-3 text-amber-500/70" />
                  <span>摘录</span>
                </>
              ) : isVoice ? (
                <>
                  <span>·</span>
                  <Mic className="w-3 h-3" />
                  <span>{formatDuration(note.duration_seconds!)}</span>
                </>
              ) : null}
              {note.location && (
                <>
                  <span>·</span>
                  <MapPin className="w-3 h-3" />
                  <span className="truncate max-w-[80px]">{note.location}</span>
                </>
              )}
              {note.tags.length > 0 && (
                <>
                  <span>·</span>
                  {note.tags.map((tag) => (
                    <span
                      key={tag}
                      className="px-1.5 py-0.5 rounded-full bg-primary/8 text-primary/80 text-[10px]"
                    >
                      {tag}
                    </span>
                  ))}
                </>
              )}
            </div>
            {!selectionMode && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setMenuPos({ x: rect.right - 160, y: rect.bottom + 4 });
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                className="shrink-0 p-1 -mr-1 rounded-md hover:bg-secondary/60 transition-colors text-muted-foreground/60"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Content — editing or display */}
          <div data-testid="card-content">
            {editing ? (
              <div className="space-y-2" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
                <textarea
                  ref={editTextareaRef}
                  autoFocus
                  value={editText}
                  onChange={(e) => {
                    setEditText(e.target.value);
                    resizeTextarea();
                  }}
                  onFocus={resizeTextarea}
                  className="w-full text-[15px] leading-[1.7] bg-secondary/30 rounded-lg p-2 border outline-none focus:ring-1 focus:ring-primary/40 resize-none min-h-[80px] max-h-[50vh] overflow-y-auto"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleSaveEdit}
                    className="bg-primary text-primary-foreground text-xs px-3 py-1.5 rounded-lg"
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="text-xs px-3 py-1.5 rounded-lg text-muted-foreground hover:bg-secondary/60"
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* 正文摘要 — 图片无 short_summary 时不显示文字 */}
                {(note.short_summary || note.title) && (!isImage || note.short_summary || imgLoadFailed) && (
                  <div
                    ref={contentRef}
                    className={cn(
                      "text-[15px] leading-[1.7] text-foreground relative",
                      !expanded && "line-clamp-4",
                    )}
                  >
                    <MarkdownContent className="text-[15px] leading-[1.7]">
                      {note.short_summary || note.title || ""}
                    </MarkdownContent>
                    {/* 内联收起按钮 — 仅正文被截断时显示 */}
                    {expanded && isClamped && (
                      <button
                        data-testid="collapse-button"
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpanded(false);
                          setTranscriptOpen(false);
                        }}
                        onPointerDown={(e) => e.stopPropagation()}
                        onPointerUp={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-0.5 ml-2 align-baseline text-xs text-primary/70 hover:text-primary transition-colors"
                      >
                        <ChevronUp className="w-3 h-3" />
                        收起
                      </button>
                    )}
                  </div>
                )}

                {/* 图片缩略图 — 置于文字摘要之后 */}
                {isImage && note.file_url && !imgLoadFailed && displaySrc && (
                  <div className="mt-3" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
                    <img
                      data-testid="image-thumbnail"
                      src={displaySrc}
                      alt=""
                      className="rounded-lg max-h-40 object-cover cursor-pointer"
                      onClick={() => setImageViewerOpen(true)}
                      onError={() => setImgLoadFailed(true)}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        imgTimerRef.current = setTimeout(() => {
                          setImageMenuOpen(true);
                        }, 500);
                      }}
                      onPointerUp={(e) => {
                        e.stopPropagation();
                        if (imgTimerRef.current) {
                          clearTimeout(imgTimerRef.current);
                          imgTimerRef.current = null;
                        }
                      }}
                      onPointerLeave={() => {
                        if (imgTimerRef.current) {
                          clearTimeout(imgTimerRef.current);
                          imgTimerRef.current = null;
                        }
                      }}
                    />
                  </div>
                )}

                {/* 录音卡片 — flomo 风格 */}
                {isVoice && !selectionMode && (
                  <div
                    data-testid="recording-card"
                    className="mt-3 rounded-xl bg-secondary/40 overflow-hidden"
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center gap-2 px-3 py-2.5">
                      <div className="flex-1 min-w-0">
                        <MiniAudioPlayer recordId={note.id} localPcmData={localCache?.pcmData} />
                      </div>
                      <button
                        type="button"
                        onClick={() => setTranscriptOpen((prev) => !prev)}
                        className="flex items-center gap-0.5 shrink-0 text-xs text-primary font-medium px-2 py-1 rounded-lg hover:bg-primary/10 transition-colors"
                      >
                        原文
                        <ChevronRight className={cn("w-3.5 h-3.5 transition-transform", transcriptOpen && "rotate-90")} />
                      </button>
                    </div>
                    {/* 原文展开面板 */}
                    {transcriptOpen && (
                      <div data-testid="transcript-panel" className="px-3 pb-3 animate-in fade-in slide-in-from-top-1">
                        <div className="border-t border-border/30 pt-2.5">
                          {detailLoading ? (
                            <div className="flex items-center gap-2 text-muted-foreground/60">
                              <div className="w-3.5 h-3.5 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
                              <span className="text-xs">加载原文...</span>
                            </div>
                          ) : detail?.transcript?.text ? (
                            <MarkdownContent className="text-sm text-foreground/70 leading-relaxed">
                              {detail.transcript.text}
                            </MarkdownContent>
                          ) : (
                            <span className="text-xs text-muted-foreground/50">暂无原文</span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* 附件卡片 — 非图片文件 */}
                {isFile && !selectionMode && (
                  <div
                    data-testid="attachment-card"
                    className="mt-3 rounded-xl bg-secondary/40 overflow-hidden"
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center gap-2.5 px-3 py-2.5">
                      <FileText className="w-5 h-5 text-muted-foreground/60 shrink-0" />
                      <span data-testid="file-name" className="text-sm text-foreground/80 truncate flex-1">
                        {note.file_name || "文件"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setTranscriptOpen((prev) => !prev)}
                        disabled={!transcriptOpen && !detailLoading && detail != null && !detail.transcript?.text}
                        className="flex items-center gap-0.5 shrink-0 text-xs text-primary font-medium px-2 py-1 rounded-lg hover:bg-primary/10 transition-colors disabled:text-muted-foreground/40 disabled:hover:bg-transparent"
                      >
                        原文
                        <ChevronRight className={cn("w-3.5 h-3.5 transition-transform", transcriptOpen && "rotate-90")} />
                      </button>
                    </div>
                    {transcriptOpen && (
                      <div data-testid="transcript-panel" className="px-3 pb-3 animate-in fade-in slide-in-from-top-1">
                        <div className="border-t border-border/30 pt-2.5">
                          {detailLoading ? (
                            <div className="flex items-center gap-2 text-muted-foreground/60">
                              <div className="w-3.5 h-3.5 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
                              <span className="text-xs">加载原文...</span>
                            </div>
                          ) : detail?.transcript?.text ? (
                            <MarkdownContent className="text-sm text-foreground/70 leading-relaxed">
                              {detail.transcript.text}
                            </MarkdownContent>
                          ) : (
                            <span className="text-xs text-muted-foreground/50">暂无原文</span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Expanded detail section — 仅在有实际内容（todos/related）时渲染 */}
          {expanded && (detailLoading || (detail && (detail.todos.length > 0 || (relatedRecords && relatedRecords.length > 0)))) && (
            <div className="mt-2 pt-2 border-t border-border/50 space-y-2 animate-in fade-in slide-in-from-top-2">
              {detailLoading ? (
                <div className="flex items-center gap-2 text-muted-foreground/60">
                  <div className="w-4 h-4 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
                  <span className="text-xs">加载中...</span>
                </div>
              ) : detail && (
                <>
                  {/* Todos */}
                  {detail.todos.length > 0 && (
                    <div>
                      <h4 className="text-xs font-medium text-muted-foreground mb-1">待办</h4>
                      {detail.todos.map((todo) => (
                        <div key={todo.id} className="flex items-center gap-2 py-0.5">
                          <div className={cn(
                            "w-3.5 h-3.5 rounded border shrink-0",
                            todo.done ? "bg-primary border-primary" : "border-muted-foreground/30",
                          )} />
                          <span className={cn(
                            "text-sm",
                            todo.done && "line-through text-muted-foreground",
                          )}>
                            {todo.text}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  {/* Related records */}
                  {relatedRecords && relatedRecords.length > 0 && (
                    <div>
                      <h4 className="text-xs font-medium text-muted-foreground mb-1.5">相关记录</h4>
                      <div className="flex flex-wrap gap-1.5">
                        {relatedRecords.map((r) => (
                          <span
                            key={r.record_id}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-secondary/60 rounded-full text-xs text-foreground/70 max-w-[200px]"
                          >
                            <span className="truncate">{r.short_summary}</span>
                            <span className="text-muted-foreground/50 shrink-0">·</span>
                            <span className="text-muted-foreground/60 shrink-0">{r.relation}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 图片全屏查看器 */}
      {imageViewerOpen && note.file_url && createPortal(
        <div
          data-testid="image-viewer"
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center"
          onClick={() => setImageViewerOpen(false)}
        >
          <img
            src={displaySrc ?? note.file_url}
            alt=""
            className="max-w-full max-h-full object-contain"
          />
          <button
            type="button"
            onClick={() => setImageViewerOpen(false)}
            className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/10 flex items-center justify-center text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>,
        document.body,
      )}

      {/* 图片管理菜单 */}
      {imageMenuOpen && createPortal(
        <>
          <div className="fixed inset-0 z-50" onClick={() => setImageMenuOpen(false)} />
          <div className="fixed bottom-0 left-0 right-0 z-60 bg-background rounded-t-2xl shadow-xl pb-safe animate-in slide-in-from-bottom">
            <div className="py-2">
              <button
                type="button"
                onClick={() => {
                  if (note.file_url) {
                    const a = document.createElement("a");
                    a.href = note.file_url;
                    a.download = note.file_name || "image";
                    a.click();
                  }
                  setImageMenuOpen(false);
                }}
                className="w-full flex items-center gap-3 px-5 py-3 text-sm hover:bg-secondary/60 transition-colors"
              >
                <Save className="w-5 h-5 text-muted-foreground" />
                保存到相册
              </button>
              <button
                type="button"
                onClick={async () => {
                  setImageMenuOpen(false);
                  const ok = await confirm({ description: "确定删除这张图片？", confirmText: "删除", destructive: true });
                  if (ok) onDelete();
                }}
                className="w-full flex items-center gap-3 px-5 py-3 text-sm text-destructive hover:bg-destructive/10 transition-colors"
              >
                <Trash2 className="w-5 h-5" />
                删除图片
              </button>
              <button
                type="button"
                onClick={() => setImageMenuOpen(false)}
                className="w-full py-3 text-sm text-muted-foreground text-center border-t border-border/50 mt-1"
              >
                取消
              </button>
            </div>
          </div>
        </>,
        document.body,
      )}

      {/* Popover menu — portal to body to escape transform containing block */}
      {menuPos && createPortal(
        <>
          <div className="fixed inset-0 z-50" onClick={() => setMenuPos(null)} />
          <div
            style={{
              position: "fixed",
              zIndex: 60,
              left: Math.min(menuPos.x, window.innerWidth - 160),
              top: Math.min(menuPos.y, window.innerHeight - 140),
            }}
            className="w-36 bg-background border rounded-xl shadow-xl py-1 animate-in fade-in zoom-in-95 duration-150"
          >
            <button
              type="button"
              onClick={handleStartEdit}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-secondary/60 transition-colors"
            >
              <Pencil className="w-4 h-4" />
              编辑
            </button>
            <button
              type="button"
              onClick={handleCopy}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm hover:bg-secondary/60 transition-colors"
            >
              <Copy className="w-4 h-4" />
              复制
            </button>
            {localCache && (
              <button
                type="button"
                onClick={handleDeleteLocalAudio}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground hover:bg-secondary/60 transition-colors"
              >
                <HardDrive className="w-4 h-4" />
                删除本地录音
              </button>
            )}
            <button
              type="button"
              onClick={handleDeleteSingle}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-destructive hover:bg-destructive/10 transition-colors"
            >
              <Trash2 className="w-4 h-4" />
              删除
            </button>
          </div>
        </>,
        document.body,
      )}
      <ConfirmDialog />
    </div>
  );
}
