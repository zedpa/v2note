/**
 * CoachMark 通用聚焦引导组件 — 单元测试
 * spec: fix-onboarding-step2-guide
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import React from "react";

// 模拟目标元素：创建 DOM 元素并 mock getBoundingClientRect
function mockElement(selector: string, rect: DOMRect) {
  const el = document.createElement("div");
  // 从 "[data-guide='fab']" 提取 "fab"
  const match = selector.match(/data-guide='([^']+)'/);
  if (match) el.setAttribute("data-guide", match[1]);
  el.getBoundingClientRect = () => rect;
  document.body.appendChild(el);
  return el;
}

const defaultRect = {
  top: 100,
  left: 50,
  width: 60,
  height: 60,
  bottom: 160,
  right: 110,
  x: 50,
  y: 100,
  toJSON: () => {},
} as DOMRect;

describe("CoachMark 聚焦引导组件", () => {
  let elements: HTMLElement[] = [];

  beforeEach(() => {
    elements = [];
  });

  afterEach(() => {
    elements.forEach((el) => el.remove());
    elements = [];
  });

  it("should_show_overlay_and_first_step_message_when_rendered", async () => {
    elements.push(mockElement("[data-guide='fab']", defaultRect));
    elements.push(mockElement("[data-guide='tab-todo']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "按住说话", placement: "top" },
            { target: "[data-guide='tab-todo']", message: "试试语音指令", placement: "bottom" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    // 遮罩出现
    expect(screen.getByTestId("coach-mark-overlay")).toBeTruthy();
    // 第一步文案
    expect(screen.getByTestId("coach-mark-message").textContent).toContain("按住说话");
  });

  it("should_advance_to_next_step_when_overlay_clicked", async () => {
    elements.push(mockElement("[data-guide='fab']", defaultRect));
    elements.push(mockElement("[data-guide='tab-todo']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "按住说话", placement: "top" },
            { target: "[data-guide='tab-todo']", message: "试试语音指令", placement: "bottom" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    // 点击遮罩 → 前进到第二步
    await act(async () => {
      fireEvent.click(screen.getByTestId("coach-mark-overlay"));
    });

    expect(screen.getByTestId("coach-mark-message").textContent).toContain("试试语音指令");
  });

  it("should_call_onComplete_when_last_step_clicked", async () => {
    elements.push(mockElement("[data-guide='fab']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "按住说话", placement: "top" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    // 点击最后一步
    await act(async () => {
      fireEvent.click(screen.getByTestId("coach-mark-overlay"));
    });

    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("should_skip_step_when_target_element_not_found", async () => {
    // 只创建 tab-todo，不创建 nonexistent 的目标
    elements.push(mockElement("[data-guide='tab-todo']", defaultRect));

    vi.useFakeTimers();

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='nonexistent']", message: "不存在的元素", placement: "top" },
            { target: "[data-guide='tab-todo']", message: "待办标签", placement: "bottom" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    // 重试 3 次（每次 500ms）后跳过
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
    }

    // 应该跳到第二步
    expect(screen.getByTestId("coach-mark-message").textContent).toContain("待办标签");

    vi.useRealTimers();
  });

  it("should_call_onComplete_when_all_steps_have_no_target", async () => {
    // 不创建任何目标元素
    vi.useFakeTimers();

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='missing1']", message: "不存在1", placement: "top" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    // 等待重试 3 次后自动跳过并完成
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
    }

    expect(onComplete).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });
});

// ────────────────────────────────────────────────────────────────
// 回归保护：fix-coach-mark-block-scroll
//
// 保护点：
//  1. overlay 用 touchmove 阈值判定（max(|Δx|, |Δy|) > 10 视为 swipe，不前进）
//  2. 跳过按钮独立 DOM、stopPropagation 不冒泡到 overlay 触发"前进"
//  3. 跳过按钮拥有 data-testid="coach-mark-skip-btn"，从 mount 第一帧可点
// ────────────────────────────────────────────────────────────────

describe("CoachMark overlay (regression: fix-coach-mark-block-scroll)", () => {
  let elements: HTMLElement[] = [];

  beforeEach(() => {
    elements = [];
  });

  afterEach(() => {
    elements.forEach((el) => el.remove());
    elements = [];
  });

  /**
   * 构造 React TouchEvent 兼容的 init 对象。jsdom 的 TouchEvent 构造器不完整，
   * fireEvent.touchXxx 接受一个 EventInit + `touches`/`changedTouches` 数组。
   */
  function touchInit(x: number, y: number) {
    return {
      touches: [{ clientX: x, clientY: y }],
      changedTouches: [{ clientX: x, clientY: y }],
    };
  }

  it("should_advance_step_when_overlay_tapped_without_swipe", async () => {
    elements.push(mockElement("[data-guide='fab']", defaultRect));
    elements.push(mockElement("[data-guide='tab-todo']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "step1", placement: "top" },
            { target: "[data-guide='tab-todo']", message: "step2", placement: "bottom" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    const overlay = screen.getByTestId("coach-mark-overlay");

    // 模拟"轻点"：touchstart → touchmove(位移 < 10px) → touchend
    await act(async () => {
      fireEvent.touchStart(overlay, touchInit(100, 200));
      fireEvent.touchMove(overlay, touchInit(103, 202)); // dx=3, dy=2, max=3
      fireEvent.touchEnd(overlay, touchInit(103, 202));
    });

    expect(screen.getByTestId("coach-mark-message").textContent).toContain("step2");
  });

  it("should_NOT_advance_when_touch_moves_more_than_10px", async () => {
    elements.push(mockElement("[data-guide='fab']", defaultRect));
    elements.push(mockElement("[data-guide='tab-todo']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "step1", placement: "top" },
            { target: "[data-guide='tab-todo']", message: "step2", placement: "bottom" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    const overlay = screen.getByTestId("coach-mark-overlay");

    // 模拟垂直滑动：dy=50（远大于 10）
    await act(async () => {
      fireEvent.touchStart(overlay, touchInit(100, 200));
      fireEvent.touchMove(overlay, touchInit(101, 250)); // dx=1, dy=50, max=50
      fireEvent.touchEnd(overlay, touchInit(101, 250));
    });

    // 仍在第一步，不前进
    expect(screen.getByTestId("coach-mark-message").textContent).toContain("step1");
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("should_NOT_advance_when_horizontal_swipe_exceeds_threshold", async () => {
    elements.push(mockElement("[data-guide='fab']", defaultRect));
    elements.push(mockElement("[data-guide='tab-todo']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "step1", placement: "top" },
            { target: "[data-guide='tab-todo']", message: "step2", placement: "bottom" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    const overlay = screen.getByTestId("coach-mark-overlay");

    // 横向滑动：dx=40，触发场景 1.5（tab 切换）但 overlay 不前进
    await act(async () => {
      fireEvent.touchStart(overlay, touchInit(100, 200));
      fireEvent.touchMove(overlay, touchInit(140, 202)); // dx=40, dy=2, max=40
      fireEvent.touchEnd(overlay, touchInit(140, 202));
    });

    expect(screen.getByTestId("coach-mark-message").textContent).toContain("step1");
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("should_advance_after_prior_swipe_when_subsequent_tap_within_threshold", async () => {
    // M1 regression: swipe 后接 tap 必须正常前进 — 防御 swipedRef 残留 bug
    elements.push(mockElement("[data-guide='fab']", defaultRect));
    elements.push(mockElement("[data-guide='tab-todo']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "step1", placement: "top" },
            { target: "[data-guide='tab-todo']", message: "step2", placement: "bottom" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    const overlay = screen.getByTestId("coach-mark-overlay");

    // 第 1 次：明确 swipe，不前进
    await act(async () => {
      fireEvent.touchStart(overlay, touchInit(100, 200));
      fireEvent.touchMove(overlay, touchInit(101, 280)); // dy=80 → swipe
      fireEvent.touchEnd(overlay, touchInit(101, 280));
    });
    expect(screen.getByTestId("coach-mark-message").textContent).toContain("step1");

    // 第 2 次：轻点，应前进
    await act(async () => {
      fireEvent.touchStart(overlay, touchInit(100, 200));
      fireEvent.touchMove(overlay, touchInit(102, 202)); // dy=2 → tap
      fireEvent.touchEnd(overlay, touchInit(102, 202));
    });
    expect(screen.getByTestId("coach-mark-message").textContent).toContain("step2");
  });

  it("should_NOT_advance_twice_when_touchend_followed_by_synthesized_click", async () => {
    // M2 regression: touchend 之后浏览器合成 click 必须被吞掉，否则单点变双前进
    elements.push(mockElement("[data-guide='fab']", defaultRect));
    elements.push(mockElement("[data-guide='tab-todo']", defaultRect));
    elements.push(mockElement("[data-guide='fab2']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "step1", placement: "top" },
            { target: "[data-guide='tab-todo']", message: "step2", placement: "bottom" },
            { target: "[data-guide='fab2']", message: "step3", placement: "top" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    const overlay = screen.getByTestId("coach-mark-overlay");

    // touchend 已前进 step1 → step2
    await act(async () => {
      fireEvent.touchStart(overlay, touchInit(100, 200));
      fireEvent.touchMove(overlay, touchInit(102, 202));
      fireEvent.touchEnd(overlay, touchInit(102, 202));
    });
    expect(screen.getByTestId("coach-mark-message").textContent).toContain("step2");

    // 紧接着合成 click（应被 350ms 抑制窗口吞掉，不再前进）
    await act(async () => {
      fireEvent.click(overlay);
    });
    expect(screen.getByTestId("coach-mark-message").textContent).toContain("step2");
  });

  it("should_NOT_advance_when_touchend_without_touchstart", async () => {
    // C3 regression: 无效 touch 序列（仅 touchend，无 touchstart）不应前进
    elements.push(mockElement("[data-guide='fab']", defaultRect));
    elements.push(mockElement("[data-guide='tab-todo']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "step1", placement: "top" },
            { target: "[data-guide='tab-todo']", message: "step2", placement: "bottom" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    const overlay = screen.getByTestId("coach-mark-overlay");

    // 孤立 touchend（被父元素吃掉了 touchstart 或异常序列）
    await act(async () => {
      fireEvent.touchEnd(overlay, touchInit(100, 200));
    });
    expect(screen.getByTestId("coach-mark-message").textContent).toContain("step1");
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("should_render_skip_button_with_data_testid", async () => {
    elements.push(mockElement("[data-guide='fab']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "step1", placement: "top" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    const skipBtn = screen.getByTestId("coach-mark-skip-btn");
    expect(skipBtn).toBeTruthy();
    // 默认即可见可点（不依赖动画延迟）
    expect((skipBtn as HTMLElement).hasAttribute("disabled")).toBe(false);
  });

  it("should_call_onComplete_when_skip_button_clicked", async () => {
    elements.push(mockElement("[data-guide='fab']", defaultRect));
    elements.push(mockElement("[data-guide='tab-todo']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "step1", placement: "top" },
            { target: "[data-guide='tab-todo']", message: "step2", placement: "bottom" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    // 处于第 1 步时点击「跳过」
    await act(async () => {
      fireEvent.click(screen.getByTestId("coach-mark-skip-btn"));
    });

    // 立即关闭：onComplete 调用一次
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("should_stop_propagation_so_skip_does_not_advance_overlay", async () => {
    elements.push(mockElement("[data-guide='fab']", defaultRect));
    elements.push(mockElement("[data-guide='tab-todo']", defaultRect));
    elements.push(mockElement("[data-guide='tab-third']", defaultRect));

    const { CoachMark } = await import("../coach-mark");
    const onComplete = vi.fn();

    await act(async () => {
      render(
        <CoachMark
          steps={[
            { target: "[data-guide='fab']", message: "step1", placement: "top" },
            { target: "[data-guide='tab-todo']", message: "step2", placement: "bottom" },
            { target: "[data-guide='tab-third']", message: "step3", placement: "bottom" },
          ]}
          onComplete={onComplete}
        />,
      );
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("coach-mark-skip-btn"));
    });

    // 即使有 3 步，跳过也仅触发 onComplete 1 次（不冒泡到 overlay 的 click → 不前进步）
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});
