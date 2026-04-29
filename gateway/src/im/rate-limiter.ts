/**
 * IM 消息限流器 — 内存滑动窗口实现
 * spec: im-gateway.md 边界条件 "消息 flooding"
 *
 * 单用户 1 分钟内最多处理 30 条消息，超限静默丢弃并通知用户
 *
 * ⚠️ 已知限制：
 * - 内存存储，cluster 模式下每个 worker 独立计数，实际阈值 = maxRequests * workerCount
 * - 生产环境高安全要求时应迁移到 Redis
 */

interface WindowEntry {
  timestamps: number[];
}

export class RateLimiter {
  private windows = new Map<string, WindowEntry>();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(maxRequests = 30, windowMs = 60_000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    // 每 10 分钟清理过期条目，防止内存泄漏
    this.cleanupTimer = setInterval(() => this.gc(), 10 * 60_000);
    if (this.cleanupTimer.unref) this.cleanupTimer.unref(); // 不阻塞进程退出
  }

  /**
   * 检查是否允许请求
   * @param key 限流键（如 userId 或 platformUid）
   * @returns true 表示允许，false 表示超限
   */
  check(key: string): boolean {
    const now = Date.now();
    let entry = this.windows.get(key);

    if (!entry) {
      entry = { timestamps: [] };
      this.windows.set(key, entry);
    }

    // 清理窗口外的旧时间戳
    const cutoff = now - this.windowMs;
    entry.timestamps = entry.timestamps.filter(t => t > cutoff);

    if (entry.timestamps.length >= this.maxRequests) {
      return false;
    }

    entry.timestamps.push(now);
    return true;
  }

  /** 重置指定 key 的计数（测试用） */
  reset(key: string): void {
    this.windows.delete(key);
  }

  /** 清理所有（测试用） */
  clear(): void {
    this.windows.clear();
  }

  /** 垃圾回收：删除窗口内无活跃时间戳的条目 */
  private gc(): void {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    for (const [key, entry] of this.windows) {
      entry.timestamps = entry.timestamps.filter(t => t > cutoff);
      if (entry.timestamps.length === 0) {
        this.windows.delete(key);
      }
    }
  }

  /** 停止清理定时器（进程退出时调用） */
  destroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }
}

/** 消息限流器单例：每用户 30 条/分钟 */
export const messageRateLimiter = new RateLimiter(30, 60_000);
