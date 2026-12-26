import { describe, expect, it } from "vitest";
import { createAsrSentences } from "./asr-sentences";

describe("录音中实时字幕", () => {
  it("同一句修订覆盖，乱序归位，不按内容误删真实重复", () => {
    const preview = createAsrSentences();
    expect(preview.append({ sentenceId: 2, text: "要通知。" })).toBe("要通知。");
    expect(preview.append({ sentenceId: 1, text: "周五。" })).toBe("周五。要通知。");
    expect(preview.append({ sentenceId: 2, text: "不要通知。" })).toBe("周五。不要通知。");
    expect(preview.append({ sentenceId: 2, text: "不要通知。" })).toBe("周五。不要通知。");
    expect(preview.append({ sentenceId: 3, text: "不要通知。" })).toBe("周五。不要通知。不要通知。");
  });
  it("旧版零起始和无编号句子可用，两次录音互不串字", () => {
    const preview = createAsrSentences();
    preview.append({ sentenceId: 0, text: "上海" });
    expect(preview.append({ sentenceId: 0, text: "上饶" })).toBe("上饶");
    preview.clear();
    expect(preview.append({ text: "明天" })).toBe("明天");
    expect(preview.append({ text: "找小李" })).toBe("明天找小李");
    preview.clear();
    expect(preview.append({ sentenceId: 1, text: "开会" })).toBe("开会");
  });
});
