"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { Send, Mic, Paperclip, Camera, Image, FileText, Link, X, Quote } from "lucide-react";
import { cn } from "@/lib/utils";
import { executeCommand, getCommandDefs } from "@/features/commands/lib/registry";
import type { CommandContext } from "@/features/commands/lib/registry";
import { notifyTextCaptureChanged, saveTextCapture, sendTodoTextCapture } from "@/features/capture/lib/text-capture";
import { emit } from "@/features/recording/lib/events";
import { fabNotify } from "@/shared/lib/fab-notify";
import { api } from "@/shared/lib/api";
import { startAiPipeline, renewAiPipeline } from "@/shared/lib/ai-processing";
import { getCurrentUser } from "@/shared/lib/auth";
import { canProcessCaptureInCloud, readCaptureCloudChoice, saveCaptureCloudChoice } from "@/shared/lib/capture-cloud-choice";
import { captureStore, type CaptureRecord } from "@/shared/lib/capture-store";
import { triggerSync } from "@/shared/lib/sync-orchestrator";

/** 可用技能定义（用于技能面板） */
const AVAILABLE_SKILLS = [
  { name: "review-guide", label: "复盘", description: "深度复盘引导" },
  { name: "todo-management", label: "拆解待办", description: "目标/项目拆解为待办" },
  { name: "munger-review", label: "芒格视角", description: "芒格决策框架分析" },
  { name: "meta-question", label: "元问题", description: "深度分析问题本质" },
  { name: "second-order-thinking", label: "二阶思考", description: "分析问题背后的问题" },
];

interface TextBottomSheetProps {
  open: boolean;
  onClose: () => void;
  recordingConsentCapture?: CaptureRecord | null;
  onStartReview?: (dateRange: { start: string; end: string }) => void;
  onCommandMode?: (text: string) => void;
  onSkillSelect?: (skillName: string) => void;
  commandContext?: Partial<CommandContext>;
  activeNotebook?: string | null;
  /** Called when mic button is tapped — closes sheet and starts recording */
  onRecordPress?: () => void;
  /** 当前页面上下文 */
  sourceContext?: "todo" | "timeline" | "chat" | "review";
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      resolve(result.includes(",") ? result.split(",")[1] : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function TextBottomSheet({
  open,
  onClose,
  recordingConsentCapture,
  onStartReview,
  onSkillSelect,
  commandContext,
  activeNotebook,
  onRecordPress,
  sourceContext = "timeline",
}: TextBottomSheetProps) {
  const [text, setText] = useState("");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [bottomOffset, setBottomOffset] = useState(0);
  const [showActions, setShowActions] = useState(false);
  const [showSkillPanel, setShowSkillPanel] = useState(false);
  const [detectedUrl, setDetectedUrl] = useState<string | null>(null);
  const [attachment, setAttachment] = useState<{ name: string; file: File } | null>(null);
  const [isPasted, setIsPasted] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [firstCapture, setFirstCapture] = useState<CaptureRecord | null>(null);
  const consentCapture = firstCapture ?? (
    recordingConsentCapture?.userId === getCurrentUser()?.id ? recordingConsentCapture : null
  );
  const submissionRef = useRef(false);
  const backdropPressedRef = useRef(false);
  const userRef = useRef(getCurrentUser()?.id ?? null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── visualViewport: keep sheet above keyboard ──
  useEffect(() => {
    if (!open) {
      setBottomOffset(0);
      return;
    }

    const vv = window.visualViewport;
    if (!vv) return;

    const update = () => {
      const offset = window.innerHeight - vv.offsetTop - vv.height;
      setBottomOffset(Math.max(0, offset));
    };

    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    update();

    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      setBottomOffset(0);
    };
  }, [open]);

  // 收起输入面板时保留草稿，且切换账号时不显示上一账号的输入。
  useEffect(() => {
    if (!open) {
      setSuggestions([]);
      setShowActions(false);
      setShowSkillPanel(false);
      setFirstCapture(null);
      backdropPressedRef.current = false;
    }
  }, [open]);

  useEffect(() => {
    const onUserChange = () => {
      const userId = getCurrentUser()?.id ?? null;
      if (userId === userRef.current) return;
      userRef.current = userId;
      setText("");
      setIsPasted(false);
      setAttachment(null);
      setFirstCapture(null);
      setSaveError(null);
    };
    window.addEventListener("auth:user-changed", onUserChange);
    return () => window.removeEventListener("auth:user-changed", onUserChange);
  }, []);

  // Command suggestions
  useEffect(() => {
    if (text === "/") {
      setSuggestions([]);
      return;
    }
    if (text.startsWith("/") && text.length > 1) {
      const partial = text.slice(1).toLowerCase();
      const matches = getCommandDefs()
        .filter(
          (c) =>
            c.name.startsWith(partial) ||
            c.aliases.some((a) => a.toLowerCase().startsWith(partial)),
        )
        .map((c) => c.name);
      setSuggestions(matches);
    } else {
      setSuggestions([]);
    }
  }, [text]);

  // Detect URL in text
  useEffect(() => {
    const urlMatch = text.match(/https?:\/\/[^\s]+/);
    setDetectedUrl(urlMatch ? urlMatch[0] : null);
  }, [text]);

  // Auto-resize textarea
  const handleInput = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    setText(value);
    setSaveError(null);

    // "/" alone → 打开技能面板
    if (/^\/\s*$/.test(value)) {
      setText("");
      setShowSkillPanel(true);
      return;
    }

    const ta = e.target;
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 160) + "px";
  }, []);

  const handlePaste = useCallback(() => {
    setIsPasted(true);
  }, []);

  const handleSubmit = useCallback(async () => {
    const trimmed = text.trim();
    const userId = getCurrentUser()?.id ?? null;
    if (submitting || submissionRef.current || userId !== userRef.current || consentCapture) return;
    setSaveError(null);

    // Handle attachment upload
    if (attachment) {
      const grant = readCaptureCloudChoice(userId)?.grant ?? null;
      if (!userId || !grant) {
        setSaveError("请先在设置中允许云端处理，再上传附件");
        return;
      }
      setSubmitting(true);
      const pid = startAiPipeline();
      try {
        const base64 = await fileToBase64(attachment.file);
        if (getCurrentUser()?.id !== userId || !canProcessCaptureInCloud(userId, grant)) return;
        const isImage = attachment.file.type.startsWith("image/");
        if (isImage) {
          await api.post("/api/v1/ingest", {
            type: "image",
            file_base64: base64,
            source_type: "material",
          }, userId);
          fabNotify.info("图片已收录");
        } else {
          await api.post("/api/v1/ingest", {
            type: "file",
            file_base64: base64,
            filename: attachment.name,
            mimeType: attachment.file.type,
            source_type: "material",
          }, userId);
          fabNotify.info(`${attachment.name} 已收录`);
        }
        renewAiPipeline(pid); // 后台 digest 可能还在跑
        emit("recording:processed");
        if (getCurrentUser()?.id === userId) {
          setText("");
          setAttachment(null);
          setIsPasted(false);
          onClose();
        }
      } catch {
        if (getCurrentUser()?.id === userId) setSaveError("上传失败，请重试");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!trimmed) return;

    // "/" alone → 打开技能面板
    if (/^\/\s*$/.test(trimmed) || trimmed === "/") {
      setText("");
      setShowSkillPanel(true);
      return;
    }

    const ctx: CommandContext = {
      ...commandContext,
      startReview: onStartReview,
    };
    const cmdResult = executeCommand(trimmed, ctx);
    if (cmdResult) {
      if (cmdResult.message) fabNotify.info(cmdResult.message);
      setText("");
      onClose();
      return;
    }

    const context = sourceContext === "todo" ? "todo" : "diary";
    submissionRef.current = true;
    setSubmitting(true);
    try {
      const saved = await saveTextCapture(text, context, activeNotebook ?? null, isPasted, userId);
      if ((getCurrentUser()?.id ?? null) !== userId) return;
      setText("");
      setIsPasted(false);
      if (userId && !readCaptureCloudChoice(userId)) {
        textareaRef.current?.blur();
        setFirstCapture(saved);
        return;
      }
      const cloudAllowed = canProcessCaptureInCloud(userId, saved.textCapture?.cloudGrant ?? null);
      if (context === "todo") {
        fabNotify.success("原文已保存在本机，可在日记查看");
        if (userId && cloudAllowed) void sendTodoTextCapture(saved.localId, userId).catch(() => {
          if (getCurrentUser()?.id === userId) fabNotify.error("待办处理状态未更新，请在日记查看原文");
        });
      } else {
        fabNotify.success("已保存在本机");
      }
      onClose();
    } catch {
      if ((getCurrentUser()?.id ?? null) === userId) {
        setSaveError("本机保存失败，原文仍在输入框，可重试");
      }
    } finally {
      submissionRef.current = false;
      setSubmitting(false);
    }
  }, [text, submitting, attachment, isPasted, commandContext, onStartReview, onClose, activeNotebook, sourceContext, consentCapture]);

  const chooseCloudProcessing = async (mode: "local" | "cloud") => {
    const userId = getCurrentUser()?.id;
    if (!consentCapture || !userId || consentCapture.userId !== userId || submissionRef.current) return;
    submissionRef.current = true;
    setSubmitting(true);
    setSaveError(null);
    try {
      const grant = saveCaptureCloudChoice(userId, mode);
      if (grant) {
        const applied = await captureStore.updateIf(consentCapture.localId, (record) => {
          if (getCurrentUser()?.id !== userId || record.userId !== userId) return null;
          if (record.textCapture) return { textCapture: { ...record.textCapture, cloudGrant: grant } };
          if (record.recordingCloudGrant !== undefined) return { recordingCloudGrant: grant };
          return null;
        });
        if (!applied) return;
        notifyTextCaptureChanged(consentCapture.localId);
        if (consentCapture.textCapture?.context === "todo") {
          void sendTodoTextCapture(consentCapture.localId, userId).catch(() => {
            if (getCurrentUser()?.id === userId) fabNotify.error("待办处理状态未更新，请在日记查看原文");
          });
        } else {
          triggerSync();
        }
      }
      if (getCurrentUser()?.id !== userId) return;
      fabNotify.success(consentCapture.textCapture?.context === "todo"
        ? "原文已保存在本机，可在日记查看"
        : "已保存在本机");
      setFirstCapture(null);
      onClose();
    } catch {
      if (getCurrentUser()?.id === userId) setSaveError("原文已保存在本机，云端处理设置保存失败，可重试");
    } finally {
      submissionRef.current = false;
      setSubmitting(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey) return;

    // Some IMEs report key code 229 without setting isComposing.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;

    event.preventDefault();
    handleSubmit();
  };

  const handleImportUrl = useCallback(() => {
    if (!detectedUrl || submitting) return;
    const userId = getCurrentUser()?.id ?? null;
    if (!userId || !readCaptureCloudChoice(userId)?.grant) {
      setSaveError("请先在设置中允许云端处理，再导入链接");
      return;
    }
    setSubmitting(true);
    const pid = startAiPipeline();
    api
      .post("/api/v1/ingest", { type: "url", content: detectedUrl, source_type: "material" }, userId)
      .then(() => {
        fabNotify.info("链接已收录");
        renewAiPipeline(pid);
        emit("recording:processed");
        if (getCurrentUser()?.id === userId) {
          setText("");
          setIsPasted(false);
          onClose();
        }
      })
      .catch(() => {
        if (getCurrentUser()?.id === userId) setSaveError("链接提取失败，可重试");
      })
      .finally(() => setSubmitting(false));
  }, [detectedUrl, onClose, submitting]);

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setAttachment({ name: file.name, file });
      setShowActions(false);
    }
    // Reset input so same file can be selected again
    e.target.value = "";
  }, []);

  const hasContent = text.trim() || attachment;

  return (
    <>
      {/* Backdrop */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/20"
          onPointerDown={() => { backdropPressedRef.current = true; }}
          onPointerCancel={() => { backdropPressedRef.current = false; }}
          onClick={() => {
            const wasPressed = backdropPressedRef.current;
            backdropPressedRef.current = false;
            if (wasPressed && !submissionRef.current && !submitting) onClose();
          }}
        />
      )}

      {/* Hidden file input — 不能用 display:none，iOS WebView 会拦截 .click() */}
      <input
        ref={fileInputRef}
        type="file"
        className="sr-only"
        accept="image/*,.pdf,.docx,.xlsx,.txt,.md,.csv"
        onChange={handleFileSelect}
      />

      {/* Action sheet for attachment options */}
      {open && showActions && (
        <div
          className="fixed inset-0 z-[52] bg-black/30"
          onClick={() => setShowActions(false)}
        >
          <div
            className="absolute bottom-0 left-0 right-0 bg-background rounded-t-2xl animate-slide-up-sheet"
            style={{ bottom: `${bottomOffset}px` }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-center pt-2.5 pb-1">
              <div className="w-10 h-1 rounded-full bg-muted-foreground/25" />
            </div>
            <div className="px-4 pt-1 pb-4 pb-safe space-y-1">
              <button
                type="button"
                onClick={() => {
                  // 先触发 file input（必须在用户手势同步调用栈内），再关闭 sheet
                  if (fileInputRef.current) {
                    fileInputRef.current.accept = "image/*";
                    fileInputRef.current.capture = "environment";
                    fileInputRef.current.click();
                  }
                  setShowActions(false);
                }}
                className="flex items-center gap-3 w-full px-3 py-3 rounded-xl hover:bg-muted/60 active:bg-muted/80 transition-colors select-none"
              >
                <Camera className="w-5 h-5 text-primary" />
                <span className="text-sm">拍照</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (fileInputRef.current) {
                    fileInputRef.current.accept = "image/*";
                    fileInputRef.current.removeAttribute("capture");
                    fileInputRef.current.click();
                  }
                  setShowActions(false);
                }}
                className="flex items-center gap-3 w-full px-3 py-3 rounded-xl hover:bg-muted/60 active:bg-muted/80 transition-colors select-none"
              >
                <Image className="w-5 h-5 text-primary" />
                <span className="text-sm">从相册选择</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (fileInputRef.current) {
                    fileInputRef.current.accept = "image/*,.pdf,.docx,.xlsx,.txt,.md,.csv";
                    fileInputRef.current.removeAttribute("capture");
                    fileInputRef.current.click();
                  }
                  setShowActions(false);
                }}
                className="flex items-center gap-3 w-full px-3 py-3 rounded-xl hover:bg-muted/60 active:bg-muted/80 transition-colors select-none"
              >
                <FileText className="w-5 h-5 text-primary" />
                <span className="text-sm">选择文件</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sheet */}
      {open && (
      <div
        className="fixed left-0 right-0 z-50 bg-background rounded-t-2xl shadow-2xl animate-slide-up-sheet"
        style={{ bottom: `${bottomOffset}px` }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Handle */}
        <div className="flex justify-center pt-2.5 pb-1">
          <div className="w-10 h-1 rounded-full bg-muted-foreground/25" />
        </div>

        <div className="px-4 pt-1 pb-4 pb-safe">
          {consentCapture ? (
            <div aria-labelledby="text-cloud-consent-title" data-testid="text-cloud-consent" className="space-y-3">
              <h2 id="text-cloud-consent-title" className="text-base font-semibold">云端处理</h2>
              <p className="text-sm text-muted-foreground">
                {consentCapture.textCapture ? "原文" : "录音"}已保存在本机。允许后将发送这条和今后的新录入，用于整理日记、识别待办或转写录音。可在设置中更改。
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={submitting} onClick={() => void chooseCloudProcessing("local")} className="min-h-12 px-3 rounded-xl bg-secondary text-sm">
                  仅保存在本机
                </button>
                <button type="button" disabled={submitting} onClick={() => void chooseCloudProcessing("cloud")} className="min-h-12 px-3 rounded-xl bg-primary text-primary-foreground text-sm">
                  允许云端处理
                </button>
              </div>
            </div>
          ) : (
          <>
          {/* Skill panel — "/" 触发 */}
          {showSkillPanel && (
            <div className="mb-3">
              <p className="text-xs text-muted-foreground mb-2">选择技能开始对话</p>
              <div className="flex gap-2 flex-wrap">
                {AVAILABLE_SKILLS.map((skill) => (
                  <button
                    key={skill.name}
                    type="button"
                    onClick={() => {
                      setShowSkillPanel(false);
                      onSkillSelect?.(skill.name);
                    }}
                    className="px-3 py-1.5 rounded-full bg-deer/10 text-deer text-xs font-medium hover:bg-deer/20 transition-colors"
                  >
                    {skill.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Command suggestions */}
          {suggestions.length > 0 && !showSkillPanel && (
            <div className="flex gap-1.5 flex-wrap mb-3">
              {suggestions.map((cmd) => (
                <button
                  key={cmd}
                  type="button"
                  onClick={() => setText(`/${cmd} `)}
                  className="text-xs px-2.5 py-1 rounded-full bg-secondary text-secondary-foreground"
                >
                  /{cmd}
                </button>
              ))}
            </div>
          )}

          {/* Attachment preview */}
          {attachment && (
            <div className="flex items-center gap-2 mb-3 px-3 py-2 rounded-xl bg-secondary">
              {attachment.file.type.startsWith("image/") ? (
                <Image className="w-4 h-4 text-primary shrink-0" />
              ) : (
                <FileText className="w-4 h-4 text-primary shrink-0" />
              )}
              <span className="text-sm text-foreground flex-1 truncate">
                {attachment.name}
              </span>
              <button
                type="button"
                onClick={() => setAttachment(null)}
                className="text-muted-foreground hover:text-foreground transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* 粘贴摘录提示 */}
          {isPasted && !attachment && !detectedUrl && text.trim() && (
            <div className="flex items-center gap-2 mb-3 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/50 dark:border-amber-800/30">
              <Quote className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <p className="text-xs text-amber-700 dark:text-amber-300 flex-1">检测到粘贴内容，将标记为摘录</p>
              <button
                type="button"
                onClick={() => setIsPasted(false)}
                className="text-[11px] px-2 py-0.5 rounded-full text-muted-foreground hover:text-foreground transition-colors"
              >
                取消标记
              </button>
            </div>
          )}

          {/* URL preview */}
          {detectedUrl && !attachment && (
            <div className="flex items-center gap-2 mb-3 px-3 py-2 rounded-xl bg-secondary">
              <Link className="w-4 h-4 text-primary shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-medium text-foreground">链接已识别</p>
                <p className="text-xs text-primary truncate">{detectedUrl}</p>
              </div>
              <button
                type="button"
                onClick={handleImportUrl}
                className="text-xs px-2.5 py-1 rounded-full bg-primary text-primary-foreground font-medium shrink-0"
              >
                导入
              </button>
            </div>
          )}

          <div className="flex items-end gap-2">
            {/* Attach button */}
            <button
              type="button"
              onClick={() => setShowActions(true)}
              className="flex items-center justify-center w-9 h-9 shrink-0 text-muted-foreground hover:text-foreground transition-colors"
            >
              <Paperclip className="w-5 h-5" />
            </button>

            <textarea
              ref={textareaRef}
              autoFocus
              value={text}
              onChange={handleInput}
              onPaste={handlePaste}
              onKeyDown={handleKeyDown}
              readOnly={submitting}
              placeholder="写点什么... 或输入 /命令"
              rows={1}
              className="flex-1 bg-transparent resize-none text-[15px] leading-relaxed outline-none placeholder:text-muted-foreground/40 max-h-40 py-1"
              style={{ minHeight: "36px" }}
            />

            {/* Mic / Send button */}
            {hasContent ? (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={submitting}
                aria-label="发送"
                data-testid="text-capture-send"
                className={cn(
                  "flex items-center justify-center w-9 h-9 rounded-full shrink-0 transition-colors",
                  "bg-primary text-primary-foreground",
                )}
              >
                <Send className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRecordPress?.();
                }}
                className="flex items-center justify-center w-9 h-9 shrink-0 text-muted-foreground hover:text-foreground transition-colors"
              >
                <Mic className="w-5 h-5" />
              </button>
            )}
          </div>
          </>
          )}
          {saveError && <p role="alert" className="mt-2 text-sm text-destructive">{saveError}</p>}
        </div>
      </div>
      )}
    </>
  );
}
