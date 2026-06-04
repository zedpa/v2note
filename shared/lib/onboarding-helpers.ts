/**
 * Onboarding 流程辅助函数 — 抽出便于单测的纯函数
 *
 * spec: fix-coach-mark-block-scroll
 *
 * 背景：CoachMark 系统在 onboarding 之后引入，老用户升级后 localStorage 里
 * 已有 `v2note:onboarded:<uid>=true` 但没有 `v2note:guide-done:<uid>`。
 * 若不补齐，老用户会被强弹 CoachMark 引导遮罩（且当前 overlay 还会阻塞滑动）。
 *
 * 该函数职责：判定当前用户是否属于"老用户升级"路径，并在 localStorage 写入
 * guide-done 标记，让后续启动不再判断、不再弹引导。
 *
 * 设计约束：
 *  - 守护 userId 非空（auth 未恢复时 effect 可能传入 null/空串）
 *  - 已写入 true 时不重复写入，避免触发 storage event 风暴
 *  - 接受任意 Storage 实例（jsdom localStorage / 内存 mock 都可注入），保持可单测
 */

const GUIDE_DONE_PREFIX = "v2note:guide-done:";

/**
 * 老用户升级路径：若 userId 有效且 guide-done 未写入，自动标记为已完成。
 *
 * @param userId 当前登录用户 ID；null/空串视为未就绪，不做任何操作
 * @param storage 目标存储（默认调用方应传入 window.localStorage）
 * @returns 是否实际写入了新的 guide-done 标记
 */
export function markGuideDoneIfOldUser(
  userId: string | null | undefined,
  storage: Storage,
): boolean {
  // 守护：userId 必须是非空字符串
  if (!userId) return false;

  const key = `${GUIDE_DONE_PREFIX}${userId}`;

  // M7 fix: storage 读写都要 try/catch
  // localStorage 在隐私模式 / quota 满 / 跨域沙箱可能抛错；不能让 effect 整体崩
  try {
    if (storage.getItem(key) === "true") return false;
    storage.setItem(key, "true");
    return true;
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[onboarding-helpers] markGuideDoneIfOldUser failed", e);
    return false;
  }
}
