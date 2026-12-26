"use client";

import { useState, useEffect } from "react";
import { X } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { fabNotify } from "@/shared/lib/fab-notify";
import { getCurrentUser } from "@/shared/lib/auth";
import {
  CAPTURE_CLOUD_CHOICE_EVENT,
  readCaptureCloudChoice,
  saveCaptureCloudChoice,
} from "@/shared/lib/capture-cloud-choice";
import {
  getSettings,
  updateSettings as saveSettings,
  type LocalSettings,
} from "@/shared/lib/local-config";
import {
  scheduleDailyNotifications,
  cancelDailyNotifications,
  requestNotificationPermission,
} from "@/shared/lib/notifications";
import {
  showQuickCaptureNotification,
  hideQuickCaptureNotification,
} from "@/features/capture/lib/persistent-notification";
import {
  startFloatingBubble,
  stopFloatingBubble,
  checkOverlayPermission,
  requestOverlayPermission,
} from "@/features/capture/lib/floating-capture";
import { Capacitor } from "@capacitor/core";
import { SwipeBack } from "@/shared/components/swipe-back";
import { IMBindingManager } from "./im-binding-manager";
import { FeedbackSheet } from "@/features/feedback/feedback-sheet";
import schema from "../lib/settings-schema.json";

interface SettingsEditorProps {
  onClose: () => void;
  onThemeChange?: (theme: string) => void;
}

export function SettingsEditor({ onClose, onThemeChange }: SettingsEditorProps) {
  const [settings, setSettings] = useState<LocalSettings | null>(null);
  const [loading, setLoading] = useState(true);
  // 意见反馈抽屉（spec: feedback-loop.md 场景 1.2 — 入口从首页浮动按钮迁移到设置页）
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [cloudChoice, setCloudChoice] = useState<"local" | "cloud" | "">("");

  useEffect(() => {
    const refresh = () => setCloudChoice(readCaptureCloudChoice(getCurrentUser()?.id ?? null)?.mode ?? "");
    refresh();
    window.addEventListener("auth:user-changed", refresh);
    window.addEventListener(CAPTURE_CLOUD_CHOICE_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener("auth:user-changed", refresh);
      window.removeEventListener(CAPTURE_CLOUD_CHOICE_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  const handleCloudChoice = (mode: "local" | "cloud") => {
    const userId = getCurrentUser()?.id;
    if (!userId) return;
    try {
      saveCaptureCloudChoice(userId, mode);
    } catch {
      fabNotify.error("云端处理设置保存失败，可重试");
    }
  };

  useEffect(() => {
    async function load() {
      const s = await getSettings();
      setSettings(s);
      setLoading(false);
    }
    load();
  }, []);

  const handleChange = async (key: string, value: unknown) => {
    if (!settings) return;

    const updated = { ...settings, [key]: value };
    setSettings(updated);

    try {
      await saveSettings(updated);

      if (key === "theme" && onThemeChange) {
        onThemeChange(value as string);
      }

      // 快捷录入通知开关
      if (key === "quickCaptureNotification") {
        if (value) {
          await showQuickCaptureNotification();
        } else {
          await hideQuickCaptureNotification();
        }
      }

      // 悬浮气泡开关
      if (key === "floatingBubble") {
        if (value) {
          const granted = await checkOverlayPermission();
          if (!granted) {
            await requestOverlayPermission();
            // 权限需要用户在系统设置页手动授予后返回，暂不启动气泡
            // 下次 App 启动时 sync-bootstrap 会检测设置并自动启动
            return;
          }
          await startFloatingBubble();
        } else {
          await stopFloatingBubble();
        }
      }

      // 通知相关字段变更时重新调度
      if (key === "dailyNotifications" || key === "morningBriefingHour" || key === "eveningSummaryHour") {
        if (updated.dailyNotifications) {
          const granted = await requestNotificationPermission();
          if (granted) {
            await scheduleDailyNotifications({
              morningHour: updated.morningBriefingHour,
              eveningHour: updated.eveningSummaryHour,
            });
          } else {
            // 权限被拒，关闭开关
            if (key === "dailyNotifications") {
              const reverted = { ...updated, dailyNotifications: false };
              setSettings(reverted);
              await saveSettings(reverted);
              fabNotify.error("通知权限未授权");
              return;
            }
          }
        } else {
          await cancelDailyNotifications();
        }
      }
    } catch {
      fabNotify.error("保存失败");
    }
  };

  if (loading || !settings) {
    return (
      <SwipeBack onClose={onClose}>
        <div className="flex items-center justify-center min-h-dvh pt-safe">
          <span className="text-sm text-muted-foreground">加载中...</span>
        </div>
      </SwipeBack>
    );
  }

  return (
    <SwipeBack onClose={onClose}>
      <div className="flex flex-col min-h-dvh pt-safe">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border/60">
          <h1 className="text-lg font-bold text-foreground">设置</h1>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-full hover:bg-secondary/60 transition-colors"
          >
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-4 py-4">
          <div className="mb-6 rounded-xl bg-card border border-border/50 p-3">
            <label htmlFor="text-cloud-setting" className="block text-sm font-medium">云端处理</label>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              用于整理日记、识别待办和转写录音。允许后从新录入开始生效。
            </p>
            <select
              id="text-cloud-setting"
              data-testid="text-cloud-setting"
              value={cloudChoice}
              onChange={(event) => handleCloudChoice(event.target.value as "local" | "cloud")}
              className="mt-2 min-h-12 rounded-lg border border-border/50 bg-secondary/50 px-2 text-sm"
            >
              <option value="" disabled>未选择</option>
              <option value="local">仅保存在本机</option>
              <option value="cloud">允许云端处理</option>
            </select>
          </div>

          {/* IM 绑定管理 */}
          <div className="mb-6">
            <h3 className="text-xs font-semibold text-muted-foreground uppercase mb-3">
              IM 绑定
            </h3>
            <IMBindingManager />
          </div>

          {/* 意见反馈入口 */}
          <div className="mb-6">
            <h3 className="text-xs font-semibold text-muted-foreground uppercase mb-3">
              帮助与反馈
            </h3>
            <button
              type="button"
              onClick={() => setFeedbackOpen(true)}
              className="w-full flex items-center justify-between p-3 rounded-xl bg-card border border-border/50 text-left"
            >
              <span className="text-sm text-foreground">意见反馈</span>
              <span className="text-xs text-muted-foreground">提交问题 / 查看进度</span>
            </button>
          </div>

          {schema.sections.map((section) => (
            <div key={section.key} className="mb-6">
              <h3 className="text-xs font-semibold text-muted-foreground uppercase mb-3">
                {section.title}
              </h3>
              <div className="space-y-3">
                {section.fields
                  .filter((field) => {
                    // 按平台过滤：仅在匹配平台上显示
                    const plat = (field as any).platform as string | undefined;
                    if (!plat) return true;
                    try { return Capacitor.getPlatform() === plat; } catch { return plat === "web"; }
                  })
                  .map((field) => (
                  <div
                    key={field.key}
                    className="flex items-center justify-between p-3 rounded-xl bg-card border border-border/50"
                  >
                    {field.type === "info" ? (
                      <div className="flex flex-col gap-1">
                        <span className="text-sm font-medium text-foreground">{field.label}</span>
                        {"description" in field && (
                          <span className="text-xs text-muted-foreground leading-relaxed">
                            {(field as any).description}
                          </span>
                        )}
                      </div>
                    ) : (
                    <span className="text-sm text-foreground">{field.label}</span>
                    )}

                    {field.type === "toggle" && (
                      <Switch
                        checked={Boolean((settings as any)[field.key])}
                        onCheckedChange={(checked) => handleChange(field.key, checked)}
                      />
                    )}

                    {field.type === "select" && (
                      <select
                        value={String((settings as any)[field.key] ?? field.default ?? "")}
                        onChange={(e) =>
                          handleChange(field.key, e.target.value === "null" ? null : e.target.value)
                        }
                        className="text-sm bg-secondary/50 border border-border/50 rounded-lg px-2 py-1.5 outline-none"
                      >
                        {"options" in field && (field.options as string[]).map((opt, idx) => {
                          const labels = "optionLabels" in field ? (field as any).optionLabels as string[] : null;
                          return (
                            <option key={opt ?? "null"} value={String(opt)}>
                              {labels?.[idx] ?? opt ?? "未设置"}
                            </option>
                          );
                        })}
                      </select>
                    )}

                    {field.type === "number" && (
                      <input
                        type="number"
                        value={Number((settings as any)[field.key] ?? field.default)}
                        min={"min" in field ? (field as any).min : undefined}
                        max={"max" in field ? (field as any).max : undefined}
                        onChange={(e) => handleChange(field.key, Number(e.target.value))}
                        className="w-20 text-sm text-right bg-secondary/50 border border-border/50 rounded-lg px-2 py-1.5 outline-none"
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}

        </div>

        <FeedbackSheet open={feedbackOpen} onOpenChange={setFeedbackOpen} />
      </div>
    </SwipeBack>
  );
}
