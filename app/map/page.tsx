"use client";

import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { useRouter } from "next/navigation";
import { fetchTopics, type TopicItem } from "@/shared/lib/api/topics";
import { PCLayout } from "@/components/layout/pc-layout";
import { KnowledgeContourMap } from "@/features/workspace/components/knowledge-contour-map";

type ViewMode = "network" | "mindmap" | "contour";
const toolbarTop = "max(3rem, var(--sync-banner-height, 0px))";

/* ── Layout helpers ── */
function computeRadialPositions(
  topics: TopicItem[],
  centerX: number,
  centerY: number,
) {
  const positions: Record<string, { x: number; y: number }> = {};
  const count = topics.length;
  if (count === 0) return positions;

  const radius = Math.max(220, count * 28);
  for (let i = 0; i < count; i++) {
    const angle = (2 * Math.PI * i) / count - Math.PI / 2;
    positions[topics[i].wikiPageId] = {
      x: centerX + radius * Math.cos(angle),
      y: centerY + radius * Math.sin(angle),
    };
  }
  return positions;
}

/* ── SVG connection lines ── */
function ConnectionLines({
  topics,
  positions,
  selectedId,
}: {
  topics: TopicItem[];
  positions: Record<string, { x: number; y: number }>;
  selectedId: string | null;
}) {
  const centerX = 600;
  const centerY = 450;

  const edges: Array<{
    from: { x: number; y: number };
    to: { x: number; y: number };
    highlight: boolean;
    strong: boolean;
  }> = [];

  // Radial edges from center to each node
  for (const t of topics) {
    const pos = positions[t.wikiPageId];
    if (!pos) continue;
    edges.push({
      from: { x: centerX, y: centerY },
      to: pos,
      highlight: selectedId === t.wikiPageId,
      strong: t.hasActiveGoal,
    });
  }

  return (
    <svg
      className="pointer-events-none absolute inset-0"
      width="100%"
      height="100%"
      style={{ minWidth: 1200, minHeight: 900 }}
    >
      {edges.map((edge, i) => {
        const mx = (edge.from.x + edge.to.x) / 2;
        const my = (edge.from.y + edge.to.y) / 2;
        const dx = edge.to.x - edge.from.x;
        const dy = edge.to.y - edge.from.y;
        const cx = mx - dy * 0.15;
        const cy = my + dx * 0.15;

        return (
          <path
            key={i}
            d={`M ${edge.from.x} ${edge.from.y} Q ${cx} ${cy} ${edge.to.x} ${edge.to.y}`}
            fill="none"
            stroke={edge.highlight ? "#C8845C" : "#E0D5C8"}
            strokeWidth={edge.strong ? 2.5 : 1.5}
            strokeOpacity={edge.highlight ? 0.8 : 0.4}
          />
        );
      })}
    </svg>
  );
}

/* ── Mind Map tree (card-style with SVG lines) ── */
function MindMapView({
  topics,
  onSelect,
  onOpen,
  selectedId,
}: {
  topics: TopicItem[];
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  selectedId: string | null;
}) {
  const containerRef = useRef<HTMLDivElement>(null);

  /* 决策C：按知识页层级（level/parentId）分组，而非旧的聚类名首字 */
  const groups = useMemo(() => {
    const byId = new Map(topics.map((t) => [t.wikiPageId, t]));
    const g: Record<string, TopicItem[]> = {};
    for (const t of topics) {
      // 顶层（level 0 或无 parent）自成一组；子节点归到父标题下
      const parent = t.parentId ? byId.get(t.parentId) : null;
      const key = parent ? parent.title : (t.level === 0 ? t.title : "其他");
      if (!g[key]) g[key] = [];
      g[key].push(t);
    }
    return g;
  }, [topics]);

  const groupEntries = Object.entries(groups);

  const rootX = 120;
  const rootY = 60;
  const groupStartX = 280;
  const itemStartX = 480;
  const groupGap = 100;
  const itemGap = 50;

  const groupPositions: Array<{ x: number; y: number }> = [];
  const itemPositions: Array<Array<{ x: number; y: number; pageId: string }>> = [];
  let currentY = rootY;

  for (const [, items] of groupEntries) {
    const groupY = currentY + (items.length * itemGap) / 2;
    groupPositions.push({ x: groupStartX, y: groupY });
    const thisItems: Array<{ x: number; y: number; pageId: string }> = [];
    for (let j = 0; j < items.length; j++) {
      thisItems.push({
        x: itemStartX,
        y: currentY + j * itemGap,
        pageId: items[j].wikiPageId,
      });
    }
    itemPositions.push(thisItems);
    currentY += items.length * itemGap + groupGap;
  }

  const totalHeight = currentY + 60;

  return (
    <div
      ref={containerRef}
      className="relative overflow-auto"
      style={{
        minHeight: "calc(100dvh - 2.5rem)",
        backgroundImage: "radial-gradient(#E0D5C8 1px, transparent 1px)",
        backgroundSize: "32px 32px",
        backgroundColor: "white",
      }}
    >
      <svg
        className="pointer-events-none absolute inset-0"
        width="100%"
        height={totalHeight}
        style={{ minWidth: 700 }}
      >
        {/* Root → group lines */}
        {groupPositions.map((gp, i) => {
          const cx = (rootX + 60 + gp.x) / 2;
          return (
            <path
              key={`rg-${i}`}
              d={`M ${rootX + 60} ${rootY + 14} Q ${cx} ${rootY + 14} ${cx} ${gp.y} T ${gp.x} ${gp.y}`}
              fill="none"
              stroke="#E0D5C8"
              strokeWidth={2}
              strokeOpacity={0.6}
            />
          );
        })}
        {/* Group → item lines */}
        {groupPositions.map((gp, i) =>
          itemPositions[i].map((ip, j) => {
            const isSelected = selectedId === ip.pageId;
            return (
              <path
                key={`gi-${i}-${j}`}
                d={`M ${gp.x + 50} ${gp.y} Q ${gp.x + 80} ${gp.y} ${(gp.x + 50 + ip.x) / 2} ${(gp.y + ip.y + 14) / 2} T ${ip.x} ${ip.y + 14}`}
                fill="none"
                stroke={isSelected ? "#C8845C" : "#E0D5C8"}
                strokeWidth={isSelected ? 2.5 : 1.5}
                strokeOpacity={isSelected ? 0.8 : 0.4}
              />
            );
          }),
        )}
      </svg>

      {/* Root node */}
      <div
        className="absolute flex h-[28px] w-[120px] items-center justify-center rounded-xl border-2 border-deer bg-white font-black text-bark shadow-lg"
        style={{ left: rootX, top: rootY }}
      >
        🧠 我的认知
      </div>

      {/* Group nodes */}
      {groupEntries.map(([group], i) => {
        const pos = groupPositions[i];
        return (
          <div
            key={group}
            className="absolute flex h-[28px] items-center rounded-lg border border-brand-border bg-cream/80 px-3 text-xs font-semibold text-bark/70 shadow-sm"
            style={{ left: pos.x, top: pos.y - 14 }}
          >
            {group}
          </div>
        );
      })}

      {/* Leaf nodes */}
      {groupEntries.map(([, items], i) =>
        items.map((t, j) => {
          const pos = itemPositions[i][j];
          const isSelected = selectedId === t.wikiPageId;
          return (
            <div
              key={t.wikiPageId}
              onClick={() => onSelect(t.wikiPageId)}
              onDoubleClick={() => onOpen(t.wikiPageId)}
              className={`absolute flex cursor-pointer items-center gap-2 rounded-xl border bg-white px-3 py-1.5 text-xs transition-all ${
                isSelected
                  ? "border-deer font-medium text-bark shadow-md"
                  : t.hasActiveGoal
                    ? "border-brand-border text-bark shadow-sm hover:border-deer"
                    : "border-brand-border/60 text-bark/60 hover:text-bark"
              }`}
              style={{ left: pos.x, top: pos.y }}
            >
              <span>{t.title}</span>
              <span className="rounded-full bg-sand px-1.5 py-0.5 text-[10px] text-[#9B8E82]">
                {t.recordCount}
              </span>
            </div>
          );
        }),
      )}
    </div>
  );
}

/* ── Floating canvas controls ── */
function CanvasControls({
  onFitView,
  onFocusSearch,
}: {
  onFitView: () => void;
  onFocusSearch: () => void;
}) {
  return (
    <div className="fixed bottom-8 right-8 z-20 flex flex-col gap-3">
      <button
        className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-bark/60 shadow-lg transition-colors hover:text-bark"
        title="缩放"
        disabled
      >
        <span className="text-sm font-bold">+</span>
      </button>
      <button
        onClick={onFitView}
        className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-bark/60 shadow-lg transition-colors hover:text-bark"
        title="缩放适配"
      >
        <span className="text-sm">⊕</span>
      </button>
      <button
        onClick={onFocusSearch}
        className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-bark/60 shadow-lg transition-colors hover:text-bark"
        title="搜索节点"
      >
        <span className="text-sm">🔍</span>
      </button>
    </div>
  );
}

/* ── Main Page ── */
export default function MapPage() {
  const router = useRouter();
  // fix-cluster-frontend-removal：地图节点改用知识页（topic）数据，弃用 cluster
  const [topics, setTopics] = useState<TopicItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("network");
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetchTopics()
      .then(setTopics)
      .catch(() => setTopics([]))
      .finally(() => setLoading(false));
  }, []);

  const filteredTopics = topics.filter((t) =>
    search ? t.title.toLowerCase().includes(search.toLowerCase()) : true,
  );

  /* Radial positions for network view */
  const centerX = 600;
  const centerY = 450;
  const positions = useMemo(
    () => computeRadialPositions(filteredTopics, centerX, centerY),
    [filteredTopics],
  );

  // 决策C：点击节点 → 跳转时间线并过滤该知识页（替代旧的成员/模式/矛盾详情面板）
  const openTopic = useCallback(
    (id: string) => {
      router.push(`/timeline?page=${encodeURIComponent(id)}`);
    },
    [router],
  );

  const handleNodeSelect = useCallback(
    (id: string) => {
      setSelectedId((cur) => (cur === id ? null : id));
    },
    [],
  );

  /* fit-to-view: scroll center node into view */
  const handleFitView = useCallback(() => {
    if (canvasRef.current) {
      const container = canvasRef.current;
      container.scrollTo({
        left: centerX - container.clientWidth / 2,
        top: centerY - container.clientHeight / 2,
        behavior: "smooth",
      });
    } else {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, []);

  const handleFocusSearch = useCallback(() => {
    searchRef.current?.focus();
  }, []);

  return (
    <PCLayout>
      <div className="relative min-h-dvh bg-cream" style={{ paddingTop: toolbarTop }}>
        {/* ── Top toolbar ── */}
        {/* fix-gateway-url-mismatch 场景 1.6：消费 --sync-banner-height，顶栏 stick 在同步告警条幅下方 */}
        <div
          className="sticky z-20 flex h-10 items-center gap-2 border-b border-brand-border bg-sand px-2 sm:px-4"
          style={{ top: toolbarTop }}
        >
          {/* View switch */}
          <div className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-cream/60 p-0.5">
            <button
              onClick={() => setViewMode("network")}
              className={`rounded px-2 py-1 text-xs transition-colors sm:px-3 ${
                viewMode === "network"
                  ? "bg-white font-medium text-bark shadow-sm"
                  : "text-bark/50 hover:text-bark/70"
              }`}
            >
              🌐 网状图
            </button>
            <button
              onClick={() => setViewMode("mindmap")}
              className={`rounded px-2 py-1 text-xs transition-colors sm:px-3 ${
                viewMode === "mindmap"
                  ? "bg-white font-medium text-bark shadow-sm"
                  : "text-bark/50 hover:text-bark/70"
              }`}
            >
              🌲 思维导图
            </button>
            <button
              onClick={() => setViewMode("contour")}
              className={`rounded px-2 py-1 text-xs transition-colors sm:px-3 ${
                viewMode === "contour"
                  ? "bg-white font-medium text-bark shadow-sm"
                  : "text-bark/50 hover:text-bark/70"
              }`}
            >
              🗻 等高线
            </button>
          </div>

          <div className="relative ml-auto min-w-0 w-48">
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索节点…"
              className="w-full rounded-lg border border-brand-border bg-white py-1.5 pl-7 pr-2 text-xs text-bark placeholder:text-bark/30 focus:border-deer focus:outline-none"
            />
            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-bark/30">
              🔍
            </span>
          </div>
        </div>

        {/* ── Content area ── */}
        {loading ? (
          <div className="p-8">
            <p className="text-sm text-bark/40">加载中…</p>
          </div>
        ) : viewMode === "contour" ? (
          /* ── Contour Map view（等高线，已用 wiki-heatmap） ── */
          <KnowledgeContourMap
            onSelectPage={(id) => openTopic(id)}
            className="min-h-[calc(100dvh-2.5rem)]"
          />
        ) : filteredTopics.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-16 text-center">
            <p className="text-3xl">🌱</p>
            <p className="mt-3 text-sm text-bark/50">
              还没有知识页。多记录一些想法，AI 会自动帮你编织出知识地图。
            </p>
          </div>
        ) : viewMode === "network" ? (
          /* ── Network Graph view ── */
          <div
            ref={canvasRef}
            className="relative overflow-auto"
            style={{
              minHeight: "calc(100dvh - 2.5rem)",
              backgroundImage:
                "radial-gradient(#E0D5C8 1px, transparent 1px)",
              backgroundSize: "32px 32px",
              backgroundColor: "white",
            }}
          >
            {/* SVG connection layer */}
            <ConnectionLines
              topics={filteredTopics}
              positions={positions}
              selectedId={selectedId}
            />

            {/* Center root node */}
            <div
              className="absolute z-10 flex h-20 w-40 cursor-default items-center justify-center rounded-xl border-2 border-deer bg-white text-xl font-black text-bark shadow-lg"
              style={{
                left: centerX - 80,
                top: centerY - 40,
              }}
            >
              🧠 我的认知
            </div>

            {/* Theme nodes */}
            {filteredTopics.map((t) => {
              const pos = positions[t.wikiPageId];
              if (!pos) return null;
              const isActive = t.hasActiveGoal;
              const isSelected = selectedId === t.wikiPageId;
              return (
                <div
                  key={t.wikiPageId}
                  onClick={() => handleNodeSelect(t.wikiPageId)}
                  onDoubleClick={() => openTopic(t.wikiPageId)}
                  className={`absolute flex h-16 w-48 cursor-pointer items-center gap-2 rounded-xl border-2 bg-white px-3 transition-all ${
                    isSelected
                      ? "z-10 scale-105 border-deer shadow-lg"
                      : isActive
                        ? "border-deer shadow-md"
                        : "border-brand-border/40 opacity-70"
                  }`}
                  style={{ left: pos.x - 96, top: pos.y - 32 }}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-bark">
                      {t.title}
                    </p>
                    <p className="mt-0.5 text-xs text-[#9B8E82]">
                      {t.recordCount} 条记录
                    </p>
                  </div>
                  {isActive && (
                    <span className="h-2 w-2 flex-shrink-0 rounded-full bg-deer" />
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          /* ── Mind Map view ── */
          <MindMapView
            topics={filteredTopics}
            onSelect={handleNodeSelect}
            onOpen={openTopic}
            selectedId={selectedId}
          />
        )}

        {/* ── Floating canvas controls ── */}
        <CanvasControls
          onFitView={handleFitView}
          onFocusSearch={handleFocusSearch}
        />

        {/* ── Right panel: 选中节点快捷操作（决策C：详情改为跳时间线） ── */}
        {selectedId && (
          <div className="fixed right-0 bottom-0 z-20 flex w-80 max-w-full flex-col gap-3 overflow-y-auto border-l border-brand-border bg-white p-5 shadow-sm" style={{ top: `calc(${toolbarTop} + 2.5rem)` }}>
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className="mb-2 self-start text-xs text-bark/40 hover:text-bark"
            >
              ✕ 关闭
            </button>
            {(() => {
              const t = topics.find((x) => x.wikiPageId === selectedId);
              if (!t) return null;
              return (
                <>
                  <h2 className="flex items-center gap-2 text-base font-bold text-bark">
                    <span className="text-lg">🧩</span>
                    {t.title}
                  </h2>
                  <p className="text-xs text-bark/60">{t.recordCount} 条记录</p>
                  {t.activeGoals.length > 0 && (
                    <section>
                      <h3 className="mb-2 text-xs font-semibold text-bark/60">
                        🎯 相关目标
                      </h3>
                      <ul className="space-y-1">
                        {t.activeGoals.map((g) => (
                          <li
                            key={g.id}
                            className="rounded px-2 py-1 text-xs text-bark"
                          >
                            {g.title}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                  <button
                    type="button"
                    onClick={() => openTopic(t.wikiPageId)}
                    className="mt-2 w-full rounded-lg bg-deer/10 py-2 text-sm font-medium text-deer hover:bg-deer/20"
                  >
                    📖 查看该主题的记录
                  </button>
                </>
              );
            })()}
          </div>
        )}
      </div>
    </PCLayout>
  );
}
