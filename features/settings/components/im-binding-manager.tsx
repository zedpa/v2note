"use client";

/**
 * IM 绑定管理 UI
 * spec: im-gateway.md 场景 1.1 / 1.4
 *
 * 展示已绑定的 IM 平台列表，支持生成绑定码和解除绑定
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { MessageSquare, Trash2, Copy, Loader2 } from "lucide-react";
import { fabNotify } from "@/shared/lib/fab-notify";

interface IMBinding {
  platform: string;
  platformUid: string;
  boundAt: string;
}

interface GenerateCodeResponse {
  code: string;
  expiresAt: string;
}

const PLATFORM_LABELS: Record<string, string> = {
  telegram: "Telegram",
  wechat_mp: "微信公众号",
  feishu: "飞书",
  dingtalk: "钉钉",
  discord: "Discord",
};

/** 可绑定的平台列表（Phase 1 仅 Telegram） */
const AVAILABLE_PLATFORMS = ["telegram"] as const;

export function IMBindingManager() {
  const [bindings, setBindings] = useState<IMBinding[]>([]);
  const [loading, setLoading] = useState(true);
  const [bindingCode, setBindingCode] = useState<{ code: string; expiresAt: Date; platform: string } | null>(null);
  const [generating, setGenerating] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [countdown, setCountdown] = useState(0);

  const fetchBindings = useCallback(async () => {
    try {
      const token = localStorage.getItem("accessToken");
      const res = await fetch("/api/v1/im/bindings", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setBindings(data.bindings ?? []);
      }
    } catch {
      // 静默失败
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchBindings();
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [fetchBindings]);

  // 倒计时更新
  useEffect(() => {
    if (!bindingCode) return;

    const updateCountdown = () => {
      const remaining = Math.max(0, Math.floor((bindingCode.expiresAt.getTime() - Date.now()) / 1000));
      setCountdown(remaining);
      if (remaining <= 0) {
        setBindingCode(null);
        if (timerRef.current) {
          clearInterval(timerRef.current);
          timerRef.current = null;
        }
      }
    };

    updateCountdown();
    timerRef.current = setInterval(updateCountdown, 1000);

    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [bindingCode]);

  const handleGenerateCode = async (platform: string) => {
    setGenerating(true);
    try {
      const token = localStorage.getItem("accessToken");
      const res = await fetch("/api/v1/im/binding/code", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ platform }),
      });

      if (!res.ok) {
        const data = await res.json();
        fabNotify.error(data.error ?? "生成绑定码失败");
        return;
      }

      const data: GenerateCodeResponse = await res.json();
      setBindingCode({
        code: data.code,
        expiresAt: new Date(data.expiresAt),
        platform,
      });
    } catch {
      fabNotify.error("网络错误");
    } finally {
      setGenerating(false);
    }
  };

  const handleUnbind = async (platform: string) => {
    if (!confirm(`确定解除 ${PLATFORM_LABELS[platform] ?? platform} 绑定？`)) return;

    try {
      const token = localStorage.getItem("accessToken");
      const res = await fetch(`/api/v1/im/bindings/${platform}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });

      if (res.ok) {
        fabNotify.success("已解除绑定");
        fetchBindings();
      } else {
        const data = await res.json();
        fabNotify.error(data.error ?? "解除绑定失败");
      }
    } catch {
      fabNotify.error("网络错误");
    }
  };

  const handleCopyCode = async () => {
    if (!bindingCode) return;
    try {
      await navigator.clipboard.writeText(bindingCode.code);
      fabNotify.success("绑定码已复制");
    } catch {
      // fallback: 选择文本
    }
  };

  const boundPlatforms = new Set(bindings.map(b => b.platform));

  if (loading) {
    return (
      <div className="flex items-center justify-center py-4">
        <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* 已绑定列表 */}
      {bindings.map((binding) => (
        <div
          key={binding.platform}
          className="flex items-center justify-between p-3 rounded-xl bg-card border border-border/50"
        >
          <div className="flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-blue-500" />
            <div>
              <span className="text-sm font-medium text-foreground">
                {PLATFORM_LABELS[binding.platform] ?? binding.platform}
              </span>
              <span className="text-xs text-muted-foreground ml-2">
                已绑定
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => handleUnbind(binding.platform)}
            className="p-1.5 rounded-lg hover:bg-destructive/10 transition-colors"
            title="解除绑定"
          >
            <Trash2 className="w-4 h-4 text-destructive" />
          </button>
        </div>
      ))}

      {/* 可绑定平台 */}
      {AVAILABLE_PLATFORMS.filter(p => !boundPlatforms.has(p)).map((platform) => (
        <div key={platform}>
          <div className="flex items-center justify-between p-3 rounded-xl bg-card border border-border/50">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-muted-foreground" />
              <span className="text-sm text-foreground">
                {PLATFORM_LABELS[platform]}
              </span>
            </div>
            <button
              type="button"
              onClick={() => handleGenerateCode(platform)}
              disabled={generating || (bindingCode?.platform === platform)}
              className="text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground disabled:opacity-50"
            >
              {generating ? "生成中..." : "绑定"}
            </button>
          </div>

          {/* 绑定码显示 */}
          {bindingCode?.platform === platform && (
            <div className="mt-2 p-4 rounded-xl bg-secondary/50 border border-border/50 text-center">
              <p className="text-xs text-muted-foreground mb-2">
                在 Telegram 中向 @V2NoteBot 发送此绑定码
              </p>
              <div className="flex items-center justify-center gap-2 mb-2">
                <span className="text-2xl font-mono font-bold tracking-widest text-foreground">
                  {bindingCode.code}
                </span>
                <button
                  type="button"
                  onClick={handleCopyCode}
                  className="p-1.5 rounded-lg hover:bg-secondary transition-colors"
                  title="复制绑定码"
                >
                  <Copy className="w-4 h-4 text-muted-foreground" />
                </button>
              </div>
              <p className="text-xs text-muted-foreground">
                {countdown > 0
                  ? `有效期：${Math.floor(countdown / 60)}:${String(countdown % 60).padStart(2, "0")}`
                  : "已过期，请重新生成"}
              </p>
            </div>
          )}
        </div>
      ))}

      {bindings.length === 0 && AVAILABLE_PLATFORMS.every(p => boundPlatforms.has(p)) && (
        <p className="text-xs text-muted-foreground text-center py-2">
          所有可用平台已绑定
        </p>
      )}
    </div>
  );
}
