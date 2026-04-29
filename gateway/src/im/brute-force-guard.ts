/**
 * 绑定码暴力破解防护
 * spec: im-gateway.md 边界条件 "绑定码暴力破解"
 *
 * 同一 IM 账号 5 分钟内最多尝试 5 次绑定码，超限后锁定 30 分钟
 *
 * ⚠️ 已知限制：cluster 模式下每个 worker 独立计数，实际阈值被稀释
 */

interface AttemptRecord {
  count: number;
  firstAttemptAt: number;
  lockedUntil: number | null;
}

export class BruteForceGuard {
  private attempts = new Map<string, AttemptRecord>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly lockoutMs: number;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(maxAttempts = 5, windowMs = 5 * 60_000, lockoutMs = 30 * 60_000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.lockoutMs = lockoutMs;
    // 每 10 分钟清理过期条目
    this.cleanupTimer = setInterval(() => this.gc(), 10 * 60_000);
    if (this.cleanupTimer.unref) this.cleanupTimer.unref();
  }

  /**
   * 检查是否允许尝试绑定码
   * @param key 唯一标识（如 platform:platformUid）
   * @returns { allowed: true } 或 { allowed: false, retryAfterMs }
   */
  check(key: string): { allowed: true } | { allowed: false; retryAfterMs: number } {
    const now = Date.now();
    const record = this.attempts.get(key);

    if (!record) {
      return { allowed: true };
    }

    // 检查是否在锁定期
    if (record.lockedUntil !== null && now < record.lockedUntil) {
      return { allowed: false, retryAfterMs: record.lockedUntil - now };
    }

    // 锁定期已过，重置
    if (record.lockedUntil !== null && now >= record.lockedUntil) {
      this.attempts.delete(key);
      return { allowed: true };
    }

    // 窗口已过期，重置
    if (now - record.firstAttemptAt > this.windowMs) {
      this.attempts.delete(key);
      return { allowed: true };
    }

    // 窗口内检查次数
    if (record.count >= this.maxAttempts) {
      // 触发锁定
      record.lockedUntil = now + this.lockoutMs;
      return { allowed: false, retryAfterMs: this.lockoutMs };
    }

    return { allowed: true };
  }

  /**
   * 记录一次尝试
   * @param key 唯一标识
   */
  recordAttempt(key: string): void {
    const now = Date.now();
    const record = this.attempts.get(key);

    if (!record) {
      this.attempts.set(key, { count: 1, firstAttemptAt: now, lockedUntil: null });
      return;
    }

    // 窗口已过期，重置
    if (now - record.firstAttemptAt > this.windowMs) {
      this.attempts.set(key, { count: 1, firstAttemptAt: now, lockedUntil: null });
      return;
    }

    record.count++;

    // 达到上限，触发锁定
    if (record.count >= this.maxAttempts) {
      record.lockedUntil = now + this.lockoutMs;
    }
  }

  /** 重置指定 key（绑定成功后调用） */
  reset(key: string): void {
    this.attempts.delete(key);
  }

  /** 清理所有（测试用） */
  clear(): void {
    this.attempts.clear();
  }

  /** 垃圾回收：删除已过期的锁定和窗口条目 */
  private gc(): void {
    const now = Date.now();
    for (const [key, record] of this.attempts) {
      // 锁定已过期
      if (record.lockedUntil !== null && now >= record.lockedUntil) {
        this.attempts.delete(key);
        continue;
      }
      // 窗口已过期且未锁定
      if (record.lockedUntil === null && now - record.firstAttemptAt > this.windowMs) {
        this.attempts.delete(key);
      }
    }
  }

  /** 停止清理定时器 */
  destroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }
}

/** 绑定码防暴力破解单例 */
export const bindingBruteForceGuard = new BruteForceGuard(5, 5 * 60_000, 30 * 60_000);
