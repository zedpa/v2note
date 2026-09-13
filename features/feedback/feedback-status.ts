/**
 * 反馈状态文案映射
 * spec: feedback-loop.md 场景 1.1 — 内部状态到用户可见文案的映射约定
 */

export type FeedbackStatus =
  | "received"
  | "duplicate"
  | "fixing"
  | "fixed_pending_release"
  | "awaiting_confirm"
  | "closed"
  | "reopened";

export interface FeedbackItem {
  id: string;
  title: string | null;
  description: string;
  category: string;
  status: FeedbackStatus;
  close_reason: string | null;
  github_issue: number | null;
  created_at: string;
}

export const FEEDBACK_CATEGORY_LABELS: Record<string, string> = {
  bug: "Bug / 异常",
  feature: "功能建议",
  question: "使用疑问",
  other: "其他",
};

/** 内部状态 → 用户可见文案 */
export function feedbackStatusText(status: string, closeReason?: string | null): string {
  switch (status) {
    case "received":
      return "已收到";
    case "duplicate":
      return "已收到（与已有反馈合并跟踪）";
    case "fixing":
    case "reopened":
      return "处理中";
    case "fixed_pending_release":
      return "已修复，待发版";
    case "awaiting_confirm":
      return "已修复待确认";
    case "closed":
      switch (closeReason) {
        case "user_confirmed":
          return "已关闭（已确认解决）";
        case "timeout":
          return "已关闭（超时未确认）";
        case "wontfix":
          return "已关闭（经评估暂不处理）";
        default:
          return "已关闭";
      }
    default:
      return status;
  }
}
