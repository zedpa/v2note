import { z } from "zod";
import { getPool } from "../../db/pool.js";
import { recordRepo, transcriptRepo, summaryRepo } from "../../db/repositories/index.js";
import type { ToolDefinition } from "../types.js";

export const createRecordTool: ToolDefinition = {
  name: "create_record",
  description: `创建一条日记/笔记。
使用：用户**明确要求**记录内容（"帮我记下"、"写一条日记"、"记录一下"）。
不用：用户提到具体要做的事 → 用 create_todo。
不用：用户要设定目标 → 用 create_goal。
不用：用户只是在聊天、闲聊、开玩笑、确认("ok"/"好的"/"嗯") → 绝对不调用此工具。
不用：用户在告诉你关于自己的信息（昵称、偏好等）→ 这是画像/记忆，不是日记。`,
  parameters: z.object({
    content: z.string().min(1).describe("日记正文内容"),
    title: z.string().max(50).optional().describe("标题（可选，不超过50字）"),
  }),
  autonomy: "notify",
  handler: async (args, ctx) => {
    const { content, title } = args;
    const ownerId = ctx.userId ?? ctx.deviceId;
    const ownerColumn = ctx.userId ? "user_id" : "device_id";
    const recordTitle = title ?? content.slice(0, 50);
    const client = await getPool().connect();
    let discardClient = false;

    // 幂等性：60 秒内同用户同内容不重复创建（防 WebSocket 重连重放）
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", [
        `create_record:${ownerColumn}:${ownerId}`,
        content,
      ]);
      const recent = await transcriptRepo.findRecentByContent(
        ownerId,
        content,
        60,
        ownerColumn,
        client,
      );
      if (recent) {
        await client.query("COMMIT");
        return {
          success: true,
          message: `日记已存在（刚刚创建的）: "${(title ?? content).slice(0, 30)}"`,
          data: { record_id: recent.record_id, title: recordTitle },
        };
      }
      const record = await recordRepo.create({
        device_id: ctx.source === "mcp" ? undefined : ctx.deviceId,
        user_id: ctx.userId,
        status: "completed",
        source: "chat_tool",
      }, client);

      await transcriptRepo.create({
        record_id: record.id,
        text: content,
        language: "zh",
      }, client);

      await summaryRepo.create({
        record_id: record.id,
        title: recordTitle,
        short_summary: content,
      }, client);

      // 标记为已消化，避免 digest 管道重新处理（工具创建的记录已有完整 summary）
      await recordRepo.markDigested(record.id, client);
      await client.query("COMMIT");

      return {
        success: true,
        message: `日记已创建: "${(title ?? content).slice(0, 30)}"`,
        data: { record_id: record.id, title: recordTitle },
        next_hint: "如果这条日记和某个目标相关，可用 create_link 关联",
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => { discardClient = true; });
      throw err;
    } finally {
      client.release(discardClient);
    }
  },
};
