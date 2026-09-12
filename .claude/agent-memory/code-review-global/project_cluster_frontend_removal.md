---
name: cluster-frontend-removal
description: Scope/blast-radius notes for removing废弃 Cluster calls from the frontend (fix-cluster-frontend-removal)
metadata:
  type: project
---

前端 Cluster 移除（fix-cluster-frontend-removal）的实际改动范围比 spec 描述更大。

**Why:** 旧 Strike→Bond→Cluster 模型在 migration 064 DROP TABLE，后端只剩 `/cognitive/stats`、`/cognitive/redigest`、`/cognitive/compile`、`/cognitive/cycle`（cognitive-stats.ts），**无 clusters 路由**。前端 13 文件仍调用，地图 404。

**How to apply:** 审查该 fix 实现时重点核查这些被 spec 低估的耦合点：
- `app/timeline/page.tsx`：cluster 不是"侧栏可选项"——它是整个左侧导航+过滤 UI。`selectedCluster` 驱动 records 查询参数（`notebook: selectedCluster`，:76）、records 过滤（:92）、是 useEffect 依赖（:122）、整个 sidebar（:195-201）、右键菜单 rename/merge/delete（:229-231）、详情面板 match（:442）。改成 topics 需要重建这套导航语义，不是删几行。
- `features/writing/components/structure-panel.tsx`：Cluster 用于 @关联的关键词匹配打分逻辑（cluster.name + cluster.keywords），换 topics 需确认 TopicItem 是否有等价 keywords 字段（topics.ts 的 TopicItem 只有 wikiPageId/title/recordCount/activeGoals/level/parentId，**无 keywords**）——匹配算法要改。
- `shared/lib/api/goals.ts` 的 updateCluster/dissolveCluster：全仓 grep 确认**无外部消费者**，是死代码，可直接删。
- `app/map/page.tsx`：732 行，ClusterSummary/ClusterDetail 贯穿网状图/思维导图/详情面板，是最大改动面。

新数据源：`shared/lib/api/topics.ts`（fetchTopics→TopicItem）、`shared/lib/api/wiki-heatmap.ts`（fetchHeatmap）均已就绪。

**Phase 3 审查实测残留（实现已合并验证，2 处 spec 偏离）：**
- `__inbox__` 未归类入口缺失：timeline 注释声称支持 `wiki_page_id=__inbox__`，但 fetchTopics 返回列表不含 inbox 项，侧栏无可点击入口 → 后端过滤在 UI 上不可达。spec 边界条件承诺「含 __inbox__ 未归类」未实现。
- `structure-panel.tsx` 改占位后**已无任何调用方**（grep 仅自身定义），成孤儿组件且留有未用 `currentText` prop。
- 命名债（非本 fix 范围，勿误判为残留）：`goals.ts` 的 `clusterLinked`/`MyWorldNode.type:"l2_cluster"|"l1_cluster"` 是后端 API shape（仍由 server 返回，不在 cluster-removal.test FORBIDDEN 清单）；`todo-workspace-view.tsx` 的 `clusterId?` 实际存 wiki_page_id。
- global-search topic 选中 `handleKeyDown` 是 pre-existing `// TODO: navigate` 空操作（cluster 时代即如此，非本 fix 回归）。
