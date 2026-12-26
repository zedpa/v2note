/**
 * 系统 Intent 封装 — 调起系统日历/闹钟 App
 * Native (Capacitor): 通过自定义插件 SystemIntentPlugin.kt 发送 Android Intent
 * Native (Harmony): 通过 JSBridge 调用系统能力（暂 no-op，后续实现）
 * Web: 静默跳过（no-op）
 */
import { getPlatform } from "./platform";

export interface SystemIntentPlugin {
  /** 调起系统日历新建事件页面 */
  insertCalendarEvent(options: {
    title: string;
    description?: string;
    beginTime: number; // 毫秒时间戳
    endTime: number; // 毫秒时间戳
  }): Promise<void>;

  /** 调起系统时钟新建闹钟页面 */
  setAlarm(options: {
    hour: number; // 0-23
    minutes: number; // 0-59
    message?: string;
  }): Promise<void>;
}

// Web/Harmony no-op: 非 Capacitor 平台静默跳过
const noopPlugin: SystemIntentPlugin = {
  insertCalendarEvent: async () => {},
  setAlarm: async () => {},
};

let pluginPromise: Promise<{ plugin: SystemIntentPlugin }> | undefined;

/**
 * 缓存插件初始化。用对象包裹 Capacitor Proxy，避免 Promise 读取插件的 .then。
 */
async function loadPlugin(): Promise<{ plugin: SystemIntentPlugin }> {
  if (getPlatform() === "capacitor") {
    try {
      const { registerPlugin } = await import("@capacitor/core");
      return { plugin: registerPlugin<SystemIntentPlugin>("SystemIntent") };
    } catch {
      return { plugin: noopPlugin };
    }
  }
  return { plugin: noopPlugin };
}

const SystemIntent: SystemIntentPlugin = {
  async insertCalendarEvent(options) {
    const { plugin } = await (pluginPromise ??= loadPlugin());
    return plugin.insertCalendarEvent(options);
  },
  async setAlarm(options) {
    const { plugin } = await (pluginPromise ??= loadPlugin());
    return plugin.setAlarm(options);
  },
};

export default SystemIntent;
