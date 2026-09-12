"use client";

import { Overlay } from "@/components/layout/overlay";

interface StructurePanelProps {
  isOpen: boolean;
  onClose: () => void;
  currentText: string;
}

/**
 * 认知结构面板。
 *
 * fix-cluster-frontend-removal（决策B）：旧的「相关主题」推荐功能已移除——
 * 它依赖已废弃的 /api/v1/cognitive/clusters 接口与关键词匹配，且与产品理念冲突
 * （不手动分类，主题由 AI 编译为 Wiki Page 自然涌现）。
 * 暂保留面板外壳作为占位，后续如需展示知识结构再基于 topics/wiki-heatmap 重建。
 */
export function StructurePanel({
  isOpen,
  onClose,
}: StructurePanelProps) {
  return (
    <Overlay isOpen={isOpen} onClose={onClose} mode="sidebar" width="280px" title="认知结构">
      <div className="flex flex-col items-center justify-center py-12 text-bark/50 dark:text-muted-foreground">
        <p className="text-sm">主题由 AI 自动编译，无需手动关联</p>
      </div>
    </Overlay>
  );
}
