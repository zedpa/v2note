/**
 * IM 适配器注册表 — 管理所有平台适配器的生命周期
 * spec: im-gateway.md Phase 1
 */

import type { IMAdapter, IMPlatform } from "./types.js";

/** 适配器注册表：按 platform 注册和获取适配器 */
export class AdapterRegistry {
  private adapters = new Map<IMPlatform, IMAdapter>();

  /** 注册适配器（每个平台只允许一个） */
  register(adapter: IMAdapter): void {
    if (this.adapters.has(adapter.platform)) {
      throw new Error(`Adapter for platform "${adapter.platform}" already registered`);
    }
    this.adapters.set(adapter.platform, adapter);
  }

  /** 获取适配器，未注册则返回 undefined */
  get(platform: IMPlatform): IMAdapter | undefined {
    return this.adapters.get(platform);
  }

  /** 获取所有已注册的平台列表 */
  platforms(): IMPlatform[] {
    return Array.from(this.adapters.keys());
  }

  /** 连接所有适配器 */
  async connectAll(): Promise<void> {
    const promises = Array.from(this.adapters.values()).map(a => a.connect());
    await Promise.all(promises);
  }

  /** 断开所有适配器 */
  async disconnectAll(): Promise<void> {
    const promises = Array.from(this.adapters.values()).map(a => a.disconnect());
    await Promise.all(promises);
  }
}

/** 全局单例 */
export const adapterRegistry = new AdapterRegistry();
