/**
 * onboarding-helpers 单元测试 — regression: fix-coach-mark-block-scroll
 *
 * 覆盖老用户升级路径的 guide-done 自动写入逻辑。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { markGuideDoneIfOldUser } from "./onboarding-helpers";

// 极简的 Storage 实现，便于覆盖：
// - getItem / setItem 的最小契约
// - 不依赖 jsdom 的 localStorage（保持纯函数可单测）
function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  const api: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
  return api;
}

describe("markGuideDoneIfOldUser (regression: fix-coach-mark-block-scroll)", () => {
  let storage: Storage;

  beforeEach(() => {
    storage = createMemoryStorage();
  });

  it("should_write_guide_done_when_onboarded_and_missing_guide_done", () => {
    const uid = "user-123";
    // 模拟老用户：已 onboarded，但从未见过 CoachMark
    storage.setItem(`v2note:onboarded:${uid}`, "true");

    const wrote = markGuideDoneIfOldUser(uid, storage);

    expect(wrote).toBe(true);
    expect(storage.getItem(`v2note:guide-done:${uid}`)).toBe("true");
  });

  it("should_not_write_when_user_id_is_null", () => {
    const setSpy = vi.spyOn(storage, "setItem");

    const wrote = markGuideDoneIfOldUser(null, storage);

    expect(wrote).toBe(false);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it("should_not_write_when_user_id_is_empty_string", () => {
    const setSpy = vi.spyOn(storage, "setItem");

    const wrote = markGuideDoneIfOldUser("", storage);

    expect(wrote).toBe(false);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it("should_not_overwrite_when_guide_done_already_true", () => {
    const uid = "user-456";
    storage.setItem(`v2note:onboarded:${uid}`, "true");
    storage.setItem(`v2note:guide-done:${uid}`, "true");
    const setSpy = vi.spyOn(storage, "setItem");

    const wrote = markGuideDoneIfOldUser(uid, storage);

    // 已经存在 → 不重复写入
    expect(wrote).toBe(false);
    expect(setSpy).not.toHaveBeenCalled();
    // 原值保持不变
    expect(storage.getItem(`v2note:guide-done:${uid}`)).toBe("true");
  });

  it("should_use_namespaced_key_per_user_id", () => {
    const uidA = "alice";
    const uidB = "bob";
    storage.setItem(`v2note:onboarded:${uidA}`, "true");
    storage.setItem(`v2note:onboarded:${uidB}`, "true");

    markGuideDoneIfOldUser(uidA, storage);

    expect(storage.getItem(`v2note:guide-done:${uidA}`)).toBe("true");
    // 不污染其他账号
    expect(storage.getItem(`v2note:guide-done:${uidB}`)).toBeNull();
  });
});
