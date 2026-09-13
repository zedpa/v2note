/**
 * Vision LLM — image description via DashScope multimodal API.
 */

import { getProvider } from "./provider.js";
import { generateText } from "ai";

const SYSTEM_PROMPT =
  "描述这张图片的内容。如果是文字截图，提取所有文字。如果是白板/笔记，提取要点。如果是照片，描述场景和关键信息。用中文回复。";

const FALLBACK = "[图片内容无法识别]";

export interface VisionResult {
  success: boolean;
  text: string;
}

/**
 * Describe an image using a vision-capable LLM.
 * @param imageUrl - HTTP URL or data URL of the image
 */
export async function describeImage(imageUrl: string): Promise<VisionResult> {
  try {
    const { provider } = getProvider();
    // 与 provider.ts 的 vision 层级统一读 AI_MODEL_VISION；VISION_MODEL 仅为旧配置兼容
    const model = process.env.AI_MODEL_VISION ?? process.env.VISION_MODEL ?? "qwen3.5-omni";

    // data URL: pass as base64 string directly; HTTP URL: pass as URL object
    const imageContent = imageUrl.startsWith("data:")
      ? { type: "image" as const, image: imageUrl }
      : { type: "image" as const, image: new URL(imageUrl) };

    const result = await generateText({
      model: provider.chat(model),
      messages: [
        {
          role: "user",
          content: [
            imageContent,
            { type: "text", text: SYSTEM_PROMPT },
          ],
        },
      ],
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(30_000),
    });

    const text = result.text || FALLBACK;
    return { success: !!result.text, text };
  } catch (err) {
    console.error("[vision] describeImage failed:", err);
    return { success: false, text: FALLBACK };
  }
}
