"use client";

import { useState, useEffect, useCallback, useRef } from "react";

// ── 类型定义 ──────────────────────────────────────────────────

export interface CoachMarkStep {
  /** 目标元素的 CSS 选择器，如 "[data-guide='fab']" */
  target: string;
  /** 引导文案（支持 \n 换行） */
  message: string;
  /** 气泡位置：spotlight 的上方或下方 */
  placement: "top" | "bottom";
}

export interface CoachMarkProps {
  steps: CoachMarkStep[];
  onComplete: () => void;
}

// ── 常量 ──────────────────────────────────────────────────────

const SPOTLIGHT_PADDING = 8;
const RETRY_DELAY = 500;
const MAX_RETRIES = 3;
const BUBBLE_MAX_WIDTH = 260;
const BUBBLE_MARGIN = 16;
/**
 * 阈值参考：iOS UIScrollView hit-test 容差约 10pt，Android touchSlop 默认约 8px。
 * 任一轴位移超过该阈值视为 swipe，touchend 不触发"前进"。
 * spec: fix-coach-mark-block-scroll 场景 1.3 / 1.4 / 1.5
 */
const TAP_MOVE_THRESHOLD = 10;

// ── 组件 ──────────────────────────────────────────────────────

export function CoachMark({ steps, onComplete }: CoachMarkProps) {
  const [currentStep, setCurrentStep] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  // 稳定 onComplete 引用，避免 useCallback 依赖变化导致 retry counter 重置
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  // 清理
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  // 查找目标元素并获取位置
  const findTarget = useCallback(() => {
    if (!mountedRef.current) return;
    if (currentStep >= steps.length) {
      onCompleteRef.current();
      return;
    }
    const step = steps[currentStep];
    const el = document.querySelector(step.target);
    if (el) {
      setRect(el.getBoundingClientRect());
      retryCountRef.current = 0;
    } else {
      retryCountRef.current += 1;
      if (retryCountRef.current >= MAX_RETRIES) {
        // 跳过当前步骤
        retryCountRef.current = 0;
        const nextStep = currentStep + 1;
        if (nextStep >= steps.length) {
          if (mountedRef.current) onCompleteRef.current();
        } else {
          if (mountedRef.current) setCurrentStep(nextStep);
        }
      } else {
        retryTimerRef.current = setTimeout(findTarget, RETRY_DELAY);
      }
    }
  }, [currentStep, steps]);

  // 当步骤变化时查找目标
  useEffect(() => {
    retryCountRef.current = 0;
    findTarget();
    return () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, [findTarget]);

  // 监听 resize + scroll 重新计算位置
  useEffect(() => {
    const recalc = () => {
      if (currentStep >= steps.length) return;
      const step = steps[currentStep];
      const el = document.querySelector(step.target);
      if (el) setRect(el.getBoundingClientRect());
    };
    window.addEventListener("resize", recalc);
    window.addEventListener("scroll", recalc, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", recalc);
      window.removeEventListener("scroll", recalc);
    };
  }, [currentStep, steps]);

  // 点击前进
  const handleClick = useCallback(() => {
    const nextStep = currentStep + 1;
    if (nextStep >= steps.length) {
      onCompleteRef.current();
    } else {
      setCurrentStep(nextStep);
    }
  }, [currentStep, steps.length]);

  // ── 触摸阈值判定（spec: fix-coach-mark-block-scroll 场景 1.3-1.5）──
  // 约束：必须使用 React JSX 默认 passive handler，禁止 preventDefault，
  //      禁止 addEventListener({ passive: false })，否则会阻塞页面 native scroll。
  //
  // 实现策略：touchstart/move 仅记录 swipe 状态；touchend 在未 swipe 时主动调用
  // handleClick。同时移除原 onClick 路径下的 swipe 检查（onClick 仍保留以兼容
  // 桌面鼠标），并在 touch 流程末尾设置 suppressNextClick 抑制 mobile 上 touchend
  // 之后的合成 click 二次触发。
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const swipedRef = useRef(false);
  // C2 fix: 用时间戳代替布尔标志，避免 suppress 状态卡死吞掉合法 click
  // （混合输入：touch + 鼠标设备 / 浏览器不发合成 click 的边缘场景）
  const suppressClickUntilRef = useRef(0);

  const handleTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    if (!t) return;
    touchStartRef.current = { x: t.clientX, y: t.clientY };
    // C1 fix: 新触摸开始必须显式重置 swipe 状态，否则上一次 touchcancel / 离开 webview
    // 导致 touchend 没跑时 swipedRef 残留为 true，本次轻点也会被拒
    swipedRef.current = false;
    // C2 fix: 新触摸开始时清掉旧的 suppress 窗口
    suppressClickUntilRef.current = 0;
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (!touchStartRef.current) return;
    const t = e.touches[0];
    if (!t) return;
    const dx = Math.abs(t.clientX - touchStartRef.current.x);
    const dy = Math.abs(t.clientY - touchStartRef.current.y);
    if (Math.max(dx, dy) > TAP_MOVE_THRESHOLD) {
      swipedRef.current = true;
    }
    // 注意：禁止 e.preventDefault() —— 保留 native scroll
  }, []);

  const handleTouchEnd = useCallback(() => {
    // C3 fix: 防御无效 touch 序列（无 touchstart 的孤立 touchend）—— 不前进
    if (!touchStartRef.current && !swipedRef.current) return;
    const wasSwiped = swipedRef.current;
    // 重置触摸起点
    touchStartRef.current = null;
    swipedRef.current = false;
    // C2 fix: 设置短时间窗口（350ms）抑制随后的合成 click，过期自动失效
    suppressClickUntilRef.current = Date.now() + 350;
    if (wasSwiped) return; // 滑动 → 不前进
    handleClick();
  }, [handleClick]);

  // touchcancel：清理状态，与 touchend 一致但不前进
  const handleTouchCancel = useCallback(() => {
    touchStartRef.current = null;
    swipedRef.current = false;
  }, []);

  // 桌面鼠标 click：若 350ms 内有过 touch 链路，跳过；否则前进
  const handleOverlayClick = useCallback(() => {
    if (Date.now() < suppressClickUntilRef.current) {
      suppressClickUntilRef.current = 0;
      return;
    }
    handleClick();
  }, [handleClick]);

  // 跳过按钮：等价于 onComplete。stopPropagation 防止事件冒泡触发 overlay 的 handler
  // （在桌面端鼠标 click 时 React 合成事件会冒泡，即使按钮独立渲染，bubbling 仍可能到达 document）。
  const handleSkip = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onCompleteRef.current();
  }, []);

  // M4 fix: 跳过按钮在 rect=null 时也必须可见（spec 场景 2.1: mount 第一帧即可点）
  // 仅在 step 已超界时整体不渲染
  if (currentStep >= steps.length) return null;

  const skipButton = (
    <button
      type="button"
      data-testid="coach-mark-skip-btn"
      onClick={handleSkip}
      style={{
        position: "fixed",
        // iOS 刘海/Android 状态栏安全区，回退到 16px
        top: "max(env(safe-area-inset-top, 0px) + 16px, 16px)",
        right: 16,
        zIndex: 10001,
        padding: "6px 12px",
        fontSize: 13,
        lineHeight: 1.2,
        color: "rgba(255,255,255,0.9)",
        background: "rgba(0,0,0,0.35)",
        border: "1px solid rgba(255,255,255,0.2)",
        borderRadius: 999,
        cursor: "pointer",
        touchAction: "manipulation",
      }}
    >
      跳过
    </button>
  );

  // 目标 rect 尚未找到 → 渲染遮罩 + 跳过按钮（无 spotlight / 气泡），用户仍可跳过
  if (!rect) {
    return (
      <>
        <div
          data-testid="coach-mark-overlay"
          onClick={handleOverlayClick}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchCancel}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9998,
            background: "rgba(0,0,0,0.3)",
            touchAction: "auto",
          }}
        />
        {skipButton}
      </>
    );
  }

  const step = steps[currentStep];

  // spotlight 位置（含 padding）
  const spotlightStyle: React.CSSProperties = {
    position: "fixed",
    top: rect.top - SPOTLIGHT_PADDING,
    left: rect.left - SPOTLIGHT_PADDING,
    width: rect.width + SPOTLIGHT_PADDING * 2,
    height: rect.height + SPOTLIGHT_PADDING * 2,
    borderRadius: 12,
    boxShadow: "0 0 0 9999px rgba(0,0,0,0.6)",
    zIndex: 9999,
    pointerEvents: "none",
  };

  // 气泡位置（含溢出修正）
  const clampedLeft = Math.max(
    BUBBLE_MARGIN,
    Math.min(rect.left, window.innerWidth - BUBBLE_MAX_WIDTH - BUBBLE_MARGIN),
  );
  const bubbleStyle: React.CSSProperties = {
    position: "fixed",
    left: clampedLeft,
    zIndex: 10000,
    maxWidth: BUBBLE_MAX_WIDTH,
  };
  if (step.placement === "top") {
    bubbleStyle.bottom = window.innerHeight - rect.top + SPOTLIGHT_PADDING + 12;
  } else {
    bubbleStyle.top = rect.bottom + SPOTLIGHT_PADDING + 12;
  }

  return (
    <>
      {/* 全屏透明点击层 —— touch 流程靠阈值判定，避免阻塞页面 native scroll */}
      <div
        data-testid="coach-mark-overlay"
        onClick={handleOverlayClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 9998,
          cursor: "pointer",
          // 提示浏览器允许在该元素上做 pan 手势（iOS / Android 现代浏览器）
          touchAction: "auto",
        }}
      />

      {/* Spotlight 镂空 */}
      <div style={spotlightStyle} />

      {/* 引导气泡 */}
      <div
        data-testid="coach-mark-message"
        style={bubbleStyle}
        className="bg-surface-lowest rounded-2xl px-4 py-3 shadow-xl"
      >
        {step.message.split("\n").map((line, i) => (
          <p key={i} className="text-sm text-on-surface leading-relaxed">
            {line}
          </p>
        ))}
        <p className="text-xs text-muted-accessible mt-2">
          {currentStep < steps.length - 1 ? "点击任意位置继续" : "点击任意位置完成"}
        </p>
      </div>

      {/* 跳过按钮 —— 独立于 overlay 渲染，z-index 高于 overlay/spotlight/气泡 */}
      {skipButton}
    </>
  );
}
