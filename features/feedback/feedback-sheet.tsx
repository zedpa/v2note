"use client";

import { useState, useEffect } from "react";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
  DrawerFooter,
} from "@/components/ui/drawer";
import { api } from "@/shared/lib/api";
import { toast } from "sonner";
import {
  feedbackStatusText,
  FEEDBACK_CATEGORY_LABELS,
  type FeedbackItem,
} from "./feedback-status";

interface FeedbackSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 初始视图：通知点击直达「我的反馈」时传 "list" */
  initialView?: "form" | "list";
}

const CATEGORIES = [
  { value: "bug", label: "Bug / 异常" },
  { value: "feature", label: "功能建议" },
  { value: "question", label: "使用疑问" },
  { value: "other", label: "其他" },
];

type View = "form" | "list";

/**
 * 反馈抽屉 — 提交反馈 + 「我的反馈」进度查看与确认
 * spec: feedback-loop.md（入口从首页浮动按钮迁移到设置页；我的反馈入口在抽屉内）
 */
export function FeedbackSheet({ open, onOpenChange, initialView = "form" }: FeedbackSheetProps) {
  const [view, setView] = useState<View>(initialView);
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("bug");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (description.trim().length < 5) {
      toast.error("请输入至少 5 个字的描述");
      return;
    }

    setSubmitting(true);
    try {
      const platform = detectPlatform();
      const logs = collectConsoleLogs();

      const result = await api.post<{ status: string; message: string }>("/api/v1/feedback", {
        description: description.trim(),
        category,
        platform,
        logs,
      });

      toast.success(result.message || "感谢反馈！");
      setDescription("");
      setCategory("bug");
      onOpenChange(false);
    } catch (err: any) {
      toast.error(err.message || "提交失败，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent>
        {view === "form" ? (
          <>
            <DrawerHeader>
              <DrawerTitle>提交反馈</DrawerTitle>
              <DrawerDescription>
                告诉我们你遇到的问题或建议，我们会尽快处理
              </DrawerDescription>
            </DrawerHeader>

            <div className="px-4 space-y-4">
              {/* 分类选择 */}
              <div className="flex gap-2 flex-wrap">
                {CATEGORIES.map((cat) => (
                  <button
                    key={cat.value}
                    onClick={() => setCategory(cat.value)}
                    className={`rounded-full px-3 py-1.5 text-sm transition-colors ${
                      category === cat.value
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:bg-muted/80"
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              {/* 描述输入 */}
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="请描述你遇到的问题或建议..."
                className="w-full min-h-[120px] rounded-lg border bg-background p-3 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-primary/50"
                maxLength={2000}
                autoFocus
              />

              <p className="text-xs text-muted-foreground">
                提交时会自动附带平台和版本信息，帮助我们更快定位问题
              </p>
            </div>

            <DrawerFooter>
              <button
                onClick={handleSubmit}
                disabled={submitting || description.trim().length < 5}
                className="w-full rounded-lg bg-primary py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-50 transition-opacity"
              >
                {submitting ? "提交中..." : "提交反馈"}
              </button>
              <button
                onClick={() => setView("list")}
                className="w-full rounded-lg py-2.5 text-sm text-muted-foreground"
              >
                我的反馈
              </button>
            </DrawerFooter>
          </>
        ) : (
          <MyFeedbackList onBack={() => setView("form")} />
        )}
      </DrawerContent>
    </Drawer>
  );
}

/**
 * 「我的反馈」列表 — 进度可见 + 待确认条目的已解决/未解决操作
 * spec: feedback-loop.md 场景 1.1 / 3.1 / 3.2
 */
function MyFeedbackList({ onBack }: { onBack: () => void }) {
  const [items, setItems] = useState<FeedbackItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [noteFor, setNoteFor] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [acting, setActing] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const result = await api.get<{ items: FeedbackItem[] }>("/api/v1/feedback/mine");
      setItems(result.items ?? []);
    } catch (err: any) {
      toast.error(err.message || "加载失败");
      setItems([]);
    } finally {
      setLoading(false);
    }
  };

  // 进入列表视图时加载
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 场景 3.1/3.2：确认已解决 / 反馈未解决（可补充说明） */
  const handleConfirm = async (id: string, resolved: boolean, noteText?: string) => {
    setActing(true);
    try {
      await api.post(`/api/v1/feedback/${id}/confirm`, {
        resolved,
        ...(noteText ? { note: noteText } : {}),
      });
      toast.success(resolved ? "感谢确认，问题已关闭" : "已重新打开，我们会继续跟进");
      setNoteFor(null);
      setNote("");
      await load();
    } catch (err: any) {
      toast.error(err.message || "操作失败，请稍后重试");
    } finally {
      setActing(false);
    }
  };

  return (
    <>
      <DrawerHeader>
        <DrawerTitle>我的反馈</DrawerTitle>
        <DrawerDescription>你提交的问题处理进度</DrawerDescription>
      </DrawerHeader>

      <div className="px-4 pb-4 space-y-3 max-h-[60dvh] overflow-y-auto">
        {loading && items === null && (
          <p className="text-sm text-muted-foreground text-center py-6">加载中...</p>
        )}
        {items !== null && items.length === 0 && (
          <p className="text-sm text-muted-foreground text-center py-6">还没有提交过反馈</p>
        )}
        {items?.map((item) => (
          <div
            key={item.id}
            className="rounded-xl border border-border/50 bg-card p-3 space-y-2"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground break-words">
                  {item.title ?? item.description.slice(0, 50)}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {FEEDBACK_CATEGORY_LABELS[item.category] ?? item.category}
                  {" · "}
                  {formatLocalDateTime(item.created_at)}
                </p>
              </div>
              <span className="shrink-0 text-xs rounded-full bg-muted px-2 py-1 text-muted-foreground">
                {feedbackStatusText(item.status, item.close_reason)}
              </span>
            </div>

            {/* 待确认条目：已解决 / 未解决 */}
            {item.status === "awaiting_confirm" && (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <button
                    onClick={() => handleConfirm(item.id, true)}
                    disabled={acting}
                    className="flex-1 rounded-lg bg-primary py-2 text-xs font-medium text-primary-foreground disabled:opacity-50"
                  >
                    已解决
                  </button>
                  <button
                    onClick={() => {
                      setNoteFor(noteFor === item.id ? null : item.id);
                      setNote("");
                    }}
                    disabled={acting}
                    className="flex-1 rounded-lg bg-secondary py-2 text-xs text-secondary-foreground disabled:opacity-50"
                  >
                    未解决
                  </button>
                </div>
                {noteFor === item.id && (
                  <div className="space-y-2">
                    <textarea
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="补充说明（可选）：问题依然存在的情况..."
                      className="w-full min-h-[60px] rounded-lg border bg-background p-2 text-xs resize-none focus:outline-none focus:ring-2 focus:ring-primary/50"
                      maxLength={1000}
                    />
                    <button
                      onClick={() => handleConfirm(item.id, false, note.trim() || undefined)}
                      disabled={acting}
                      className="w-full rounded-lg bg-primary py-2 text-xs font-medium text-primary-foreground disabled:opacity-50"
                    >
                      提交
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      <DrawerFooter>
        <button
          onClick={onBack}
          className="w-full rounded-lg py-2.5 text-sm text-muted-foreground"
        >
          返回
        </button>
      </DrawerFooter>
    </>
  );
}

/** UTC ISO → 本地可读时间（浏览器自动按本地时区） */
function formatLocalDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** 检测当前平台 */
function detectPlatform(): string {
  if (typeof window === "undefined") return "unknown";

  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("electron")) return "electron";
  if (ua.includes("harmony")) return "harmony";
  if (ua.includes("android")) return "android";
  if (ua.includes("iphone") || ua.includes("ipad")) return "ios";
  return "web";
}

/** 收集最近的 console 日志（简化版） */
function collectConsoleLogs(): string {
  // 浏览器环境下无法回溯 console 历史
  // 仅收集基础环境信息作为诊断数据
  if (typeof window === "undefined") return "";

  const info = [
    `Platform: ${detectPlatform()}`,
    `UserAgent: ${navigator.userAgent}`,
    `URL: ${window.location.href}`,
    `Screen: ${screen.width}x${screen.height}`,
    `Viewport: ${window.innerWidth}x${window.innerHeight}`,
    `Online: ${navigator.onLine}`,
    `Time: ${new Date().toISOString()}`,
  ];

  return info.join("\n");
}
