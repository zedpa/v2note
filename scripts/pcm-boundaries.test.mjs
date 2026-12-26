// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

function recorder(rate) {
  let Processor;
  const messages = [];
  runInNewContext(readFileSync("public/worklets/pcm-processor.js", "utf8"), {
    console, sampleRate: rate, Float32Array, Int16Array, ArrayBuffer,
    AudioWorkletProcessor: class {
      port = { postMessage: value => messages.push(value) };
    },
    registerProcessor(name, ctor) {
      expect(name).toBe("pcm-processor");
      Processor = ctor;
    },
  });
  const mic = new Processor({ processorOptions: { sampleRate: rate } });
  function read() {
    const data = Buffer.concat(messages.filter(value => value instanceof ArrayBuffer).map(value => Buffer.from(value)));
    return new Int16Array(data.buffer, data.byteOffset, data.byteLength / 2);
  }
  function feed(input) {
    for (let i = 0; i < input.length; i += 128) mic.process([[input.subarray(i, i + 128)]]);
  }
  const flush = () => mic.port.onmessage?.({ data: { type: "flush" } });
  return { feed, flush, read, messages };
}

describe("手机录音边界样本", () => {
  it.each([1, 127, 1599, 1600, 1601, 3199, 16407])("16 kHz 输入 %i 个样本首尾完整，停止后不多录", count => {
    const mic = recorder(16000);
    const audio = new Float32Array(count).fill(0.5);
    audio[0] = -1;
    if (count > 1) audio[count - 1] = 1;
    mic.feed(audio);
    mic.flush();
    expect(mic.read()).toHaveLength(count);
    expect(mic.read()[0]).toBe(-32768);
    if (count > 1) expect(mic.read().at(-1)).toBe(32767);
    expect(mic.messages.at(-1)).toMatchObject({ type: "flushed" });
    mic.feed(new Float32Array(3200).fill(1));
    mic.flush();
    expect(mic.read()).toHaveLength(count);
  });
  it.each([44100, 48000])("%i Hz 输入跨 128 样本分块连续重采样，三秒误差不超过一个样本", rate => {
    const mic = recorder(rate);
    mic.feed(new Float32Array(rate * 3).fill(0.25));
    mic.flush();
    expect(Math.abs(mic.read().length - 48000)).toBeLessThanOrEqual(1);
    expect(mic.read().every(n => Math.abs(n - 8192) <= 1)).toBe(true);
  });
});
