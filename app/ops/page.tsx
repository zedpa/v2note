"use client";

/**
 * 运营仪表盘（/ops）— AI-Native Ops Phase 5
 * spec: ops-dashboard.md
 *
 * 独立页面：不进主导航、不用 PCLayout（桌面端直接 URL 访问）。
 * 进入拉取一次 + 手动刷新；401/403/503 → 无权限提示；其他失败 → 错误 + 重试。
 */

import { useCallback, useEffect, useState } from "react";
import { initAuth, isLoggedIn } from "@/shared/lib/auth";
import {
  fetchOpsOverview,
  type OpsOverview,
  type FeedbackStatus,
} from "@/shared/lib/api/ops";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

type PageState = "loading" | "forbidden" | "error" | "ready";

/** 漏斗卡片展示顺序（spec 场景 1.1） */
const STATUS_ORDER: FeedbackStatus[] = [
  "received",
  "fixing",
  "fixed_pending_release",
  "awaiting_confirm",
  "closed",
  "duplicate",
  "reopened",
];

const STATUS_LABELS: Record<FeedbackStatus, string> = {
  received: "已收到",
  fixing: "修复中",
  fixed_pending_release: "已修复待发版",
  awaiting_confirm: "待用户确认",
  closed: "已关闭",
  duplicate: "重复",
  reopened: "重开",
};

const SOURCE_LABELS: Record<string, string> = {
  "in-app": "应用内",
  sentry: "Sentry",
};

/** 权限类错误（401/403/503 或 token 过期被登出）→ 无权限提示 */
function isForbiddenError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  if (status === 401 || status === 403 || status === 503) return true;
  const msg = (err as Error)?.message ?? "";
  return msg.includes("登录已过期");
}

/** 纯展示格式化：ISO Z → 本地时间（时区契约：new Date(iso) 本地解析，显式 locale） */
function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** 无标题时显示描述摘要（spec 场景 1.2） */
function feedbackTitle(item: OpsOverview["feedback"]["recent"][number]): string {
  if (item.title) return item.title;
  return item.description.length > 50
    ? `${item.description.slice(0, 50)}…`
    : item.description;
}

export default function OpsPage() {
  const [state, setState] = useState<PageState>("loading");
  const [data, setData] = useState<OpsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState("loading");
    setError(null);
    try {
      const overview = await fetchOpsOverview();
      setData(overview);
      setState("ready");
    } catch (err) {
      // 失败不渲染半成品数据
      setData(null);
      if (isForbiddenError(err)) {
        setState("forbidden");
      } else {
        setError((err as Error)?.message ?? "加载失败");
        setState("error");
      }
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void initAuth().then(() => {
      if (cancelled) return;
      // 场景 4.1：未登录直接显示无权限，不打接口
      if (!isLoggedIn()) {
        setState("forbidden");
        return;
      }
      void load();
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  if (state === "loading") {
    return <div className="p-8 text-muted-foreground">加载中…</div>;
  }

  if (state === "forbidden") {
    return (
      <div className="p-8">
        <h1 className="text-xl font-semibold">无权限</h1>
        <p className="mt-2 text-muted-foreground">
          该页面仅管理员可见，请使用管理员账号登录后访问。
        </p>
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="p-8">
        <h1 className="text-xl font-semibold">加载失败</h1>
        <p className="mt-2 text-muted-foreground">{error}</p>
        <Button className="mt-4" onClick={() => void load()}>
          重试
        </Button>
      </div>
    );
  }

  if (!data) return null;

  const { feedback, releases, metrics } = data;

  return (
    <div className="mx-auto max-w-5xl space-y-8 p-8">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">运营仪表盘</h1>
        <Button variant="outline" onClick={() => void load()}>
          刷新
        </Button>
      </div>

      {/* 场景 3.1：核心指标 */}
      <section aria-label="核心指标">
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <MetricCard label="用户总数" value={metrics.totalUsers} />
          <MetricCard label="7 日活跃用户" value={metrics.activeUsers7d} />
          <MetricCard label="记录总数" value={metrics.totalRecords} />
          <MetricCard label="24 小时新增记录" value={metrics.recordsLast24h} />
        </div>
      </section>

      {/* 场景 1.1：反馈漏斗 */}
      <section aria-label="反馈漏斗">
        <h2 className="mb-3 text-lg font-semibold">反馈漏斗</h2>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4 lg:grid-cols-7">
          {STATUS_ORDER.map((status) => (
            <MetricCard
              key={status}
              label={STATUS_LABELS[status]}
              value={feedback.byStatus[status] ?? 0}
            />
          ))}
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          反馈总量 {feedback.totals.total} · 应用内 {feedback.totals.inApp} ·
          Sentry {feedback.totals.sentry} · 已关联 Issue {feedback.totals.linkedIssue}
        </p>
      </section>

      {/* 场景 1.2：最近反馈 */}
      <section aria-label="最近反馈">
        <h2 className="mb-3 text-lg font-semibold">最近反馈</h2>
        {feedback.recent.length === 0 ? (
          <p className="text-muted-foreground">暂无反馈</p>
        ) : (
          <ul className="space-y-2">
            {feedback.recent.map((item) => (
              <li key={item.id}>
                <Card>
                  <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                    <span className="font-medium">{feedbackTitle(item)}</span>
                    <span className="text-sm text-muted-foreground">
                      {SOURCE_LABELS[item.source] ?? item.source}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {item.severity ?? "—"}
                    </span>
                    <span className="text-sm">{STATUS_LABELS[item.status] ?? item.status}</span>
                    {item.githubIssue !== null && (
                      <span className="text-sm text-blue-600">#{item.githubIssue}</span>
                    )}
                    <span className="ml-auto text-sm text-muted-foreground">
                      {formatTime(item.createdAt)}
                    </span>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 场景 2.1：最近发版 */}
      <section aria-label="最近发版">
        <h2 className="mb-3 text-lg font-semibold">最近发版</h2>
        {releases.length === 0 ? (
          <p className="text-muted-foreground">暂无发版记录</p>
        ) : (
          <ul className="space-y-2">
            {releases.map((rel) => (
              <li key={rel.id}>
                <Card>
                  <CardContent className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                    <span className="font-medium">v{rel.version}</span>
                    <span className="text-sm text-muted-foreground">{rel.releaseType}</span>
                    <span className="text-sm text-muted-foreground">{rel.platform}</span>
                    <span className="text-sm">
                      {rel.isActive ? "已启用" : "已停用"}
                    </span>
                    <span className="ml-auto text-sm text-muted-foreground">
                      {formatTime(rel.createdAt)}
                    </span>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function MetricCard({ label, value }: { label: string; value: number }) {
  return (
    <Card>
      <CardHeader className="pb-1">
        <CardTitle className="text-sm font-normal text-muted-foreground">
          {label}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <span className="text-2xl font-bold">{value}</span>
      </CardContent>
    </Card>
  );
}
