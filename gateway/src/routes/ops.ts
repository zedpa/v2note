/**
 * 运营仪表盘路由 — AI-Native Ops Phase 5
 * spec: ops-dashboard.md
 *
 * GET /api/v1/ops/overview — 反馈漏斗 + 最近反馈 + 最近发版 + 使用指标
 * 鉴权：管理员 JWT（userId === ADMIN_USER_ID）或 Bearer INTERNAL_API_TOKEN，任一通过即放行。
 */

import type { Router } from "../router.js";
import type { IncomingMessage } from "node:http";
import { sendJson, sendError } from "../lib/http-helpers.js";
import { verifyAccessToken } from "../auth/jwt.js";
import { checkInternalToken } from "../handlers/feedback-loop.js";
import {
  getFeedbackOverview,
  listRecentReleases,
  getUsageMetrics,
} from "../db/repositories/ops.js";
import { sweepStaleRecords } from "../jobs/sweep-stale-records.js";
import { captureException } from "../lib/sentry.js";

interface AccessDenial {
  status: number;
  message: string;
}

/**
 * 权限分层（spec 场景 4.1/4.2/4.3/5.3 + 接口约定错误定义）：
 * 1. 内部 token 通过 → 放行（不要求 ADMIN_USER_ID 配置）
 * 2. 无任何凭证（无 Authorization 头或无法解析）→ 401
 * 3. JWT 无效 → 401
 * 4. JWT 有效但 ADMIN_USER_ID 未配置 → 503（管理功能未配置，不静默放行）
 * 5. JWT userId 非管理员 → 403
 * 返回 null 表示放行。
 *
 * 注意顺序：「未配置管理员」只影响已认证用户的判定，
 * 未认证请求一律 401，不能因配置缺失变成 503。
 */
function checkOpsAccess(req: IncomingMessage): AccessDenial | null {
  if (checkInternalToken(req.headers["authorization"] as string | undefined)) {
    return null;
  }

  const authHeader = req.headers["authorization"];
  if (!authHeader?.startsWith("Bearer ")) {
    return { status: 401, message: "Unauthorized" };
  }

  let userId: string;
  try {
    userId = verifyAccessToken(authHeader.slice(7)).userId;
  } catch {
    return { status: 401, message: "Unauthorized" };
  }

  const adminId = process.env.ADMIN_USER_ID;
  if (!adminId) {
    return { status: 503, message: "管理功能未配置" };
  }
  if (userId !== adminId) {
    return { status: 403, message: "Forbidden" };
  }
  return null;
}

export function registerOpsRoutes(router: Router) {
  router.get("/api/v1/ops/overview", async (req, res) => {
    const denial = checkOpsAccess(req);
    if (denial) {
      sendError(res, denial.message, denial.status);
      return;
    }

    try {
      const [feedback, releases, metrics] = await Promise.all([
        getFeedbackOverview(),
        listRecentReleases(),
        getUsageMetrics(),
      ]);

      // 接口约定：camelCase 输出；时间字段为 ISO 8601 带 Z（pool type parser 保证），原样透传
      sendJson(res, {
        feedback: {
          byStatus: feedback.byStatus,
          totals: feedback.totals,
          recent: feedback.recent.map((row) => ({
            id: row.id,
            title: row.title,
            description: row.description,
            source: row.source,
            severity: row.severity,
            status: row.status,
            githubIssue: row.github_issue,
            createdAt: row.created_at,
          })),
        },
        releases: releases.map((row) => ({
          id: row.id,
          version: row.version,
          versionCode: row.version_code,
          platform: row.platform,
          releaseType: row.release_type,
          isActive: row.is_active,
          createdAt: row.created_at,
        })),
        metrics,
      });
    } catch (err: any) {
      // 场景 5.2 服务端侧：聚合失败 → 500，不返回半成品数据
      console.error("[ops] overview failed:", err.message);
      captureException(err);
      sendError(res, "Internal error", 500);
    }
  });

  /**
   * POST /api/v1/ops/sweep-stale — 立即执行一次僵尸 record 清扫
   * spec: fix-processing-stuck.md 场景 3.1/3.2
   * 用途：运维手动触发 + E2E 验证锚点；鉴权与 overview 一致
   */
  router.post("/api/v1/ops/sweep-stale", async (req, res) => {
    const denial = checkOpsAccess(req);
    if (denial) {
      sendError(res, denial.message, denial.status);
      return;
    }

    try {
      const { swept } = await sweepStaleRecords();
      sendJson(res, { swept });
    } catch (err: any) {
      console.error("[ops] sweep-stale failed:", err.message);
      captureException(err);
      sendError(res, "Internal error", 500);
    }
  });
}
