---
id: "fix-cluster-frontend-removal"
title: "Fix: 清除前端已废弃 Cluster 调用，地图改用 Wiki/Topic 数据源"
status: completed
domain: cognitive
risk: high
dependencies: ["topic-lifecycle.md", "cognitive-wiki-migration.md"]
superseded_by: null
backport: topic-lifecycle.md#场景 1.1
created: 2026-06-17
updated: 2026-06-17
---

# Fix: 清除前端已废弃 Cluster 调用，地图改用 Wiki/Topic 数据源

## 概述
旧模型 Strike→Bond→Cluster 已在 migration 064 废弃（DROP TABLE），后端已无 `/api/v1/cognitive/clusters` 路由。但前端 13 个文件仍在调用 cluster 相关接口，导致地图页 404、显示「暂无聚类数据」，写作页 @提及、全局搜索、结构面板、时间线侧栏等也静默失败。本 fix 彻底移除前端对 cluster 的依赖，统一切换到新的 Wiki/Topic 数据源（`GET /api/v1/topics`、wiki-heatmap）。

## 复现条件
- 用户打开地图页 `/map`
- 控制台报 `404 @ /api/v1/cognitive/clusters`
- 地图显示「暂无聚类数据」，三种视图（网状图/思维导图/等高线）无内容

## 根因
- 后端 cluster 概念与表已废弃，路由删除（gateway 仅余 `/cognitive/stats`、`/cognitive/redigest`）
- 前端残留 cluster 调用点（13 文件），主要：
  - `app/map/page.tsx` — 网状图/思维导图依赖 `fetchClusters/fetchClusterDetail`（等高线已用 wiki-heatmap）
  - `app/write/page.tsx:160` — @提及加载 clusters
  - `app/timeline/page.tsx:35,47` — 侧栏 clusters
  - `features/writing/components/structure-panel.tsx` — @关联 clusters
  - `features/notes/components/notes-timeline.tsx` — 「路路发现」读 `stats.top_clusters`
  - `features/search/components/global-search.tsx` — 搜索 @候选读 clusters
  - `shared/lib/api/cognitive.ts` — Cluster 类型与 fetchClusters/fetchClusterDetail
  - `shared/lib/api/goals.ts:113-119` — updateCluster/dissolveCluster
- 新数据源已就绪：`shared/lib/api/topics.ts`（fetchTopics → TopicItem）、`shared/lib/api/wiki-heatmap.ts`（fetchHeatmap）

## 1. 认知地图

### 场景 1.1: 打开地图查看知识结构
```
假设 (Given)  账号下已有若干知识页（wiki page）
当   (When)   用户打开 /map 页面
那么 (Then)   地图显示基于知识页的节点，而非「暂无聚类数据」
并且 (And)    控制台不出现 cluster 相关 404 报错
```

### 场景 1.2: 切换地图三种视图
```
假设 (Given)  地图已加载知识页数据
当   (When)   用户切换「网状图 / 思维导图 / 等高线」三个视图
那么 (Then)   每个视图都能基于知识页/主题数据渲染内容
并且 (And)    不出现空白或崩溃
```

### 场景 1.3: 点击地图节点查看该主题内容（决策C）
```
假设 (Given)  地图显示了若干知识页节点
当   (When)   用户点击某个节点
那么 (Then)   跳转到时间线并只显示该知识页关联的记录
并且 (And)    不再弹出旧的成员/模式/矛盾详情面板
```

## 2. 写作与搜索的关联候选

### 场景 2.1: 写作页 @提及候选
```
假设 (Given)  用户在写作页输入触发 @提及
当   (When)   用户输入 @ 前缀
那么 (Then)   候选列表展示知识页/目标作为可关联项
并且 (And)    候选数据正常加载，不因 cluster 接口失败而空白
```

### 场景 2.2: 全局搜索的主题候选
```
假设 (Given)  用户打开全局搜索
当   (When)   用户查看可选主题/页面候选
那么 (Then)   候选来自知识页数据
并且 (And)    不出现 cluster 接口报错
```

## 3. 时间线主题导航（决策A）

### 场景 3.1: 时间线侧栏按知识页过滤
```
假设 (Given)  账号下有若干 AI 编译的知识页
当   (When)   用户打开 /timeline 并点击左侧某个知识页
那么 (Then)   中间时间线只显示归属该知识页的日记
并且 (And)    点击「全部」恢复显示所有日记
```

### 场景 3.2: 主题手动管理入口已移除（决策B）
```
假设 (Given)  用户在时间线页
当   (When)   用户右键点击左侧某个知识页
那么 (Then)   不再弹出「重命名/合并/删除」菜单
并且 (And)    侧栏不再有「+新主题」按钮
```

## 4. 异常与降级

### 场景 4.1: 账号暂无知识页
```
假设 (Given)  新账号还没有任何知识页
当   (When)   用户打开 /map 页面
那么 (Then)   地图显示友好的空状态提示
并且 (And)    不白屏、不报错
```

### 场景 4.2: 「路路发现」洞察卡片
```
假设 (Given)  时间线顶部展示「路路发现」洞察卡片
当   (When)   用户打开时间线
那么 (Then)   洞察卡片基于知识页热度数据生成文案
并且 (And)    不依赖已废弃的 top_clusters 字段
```

## 验收行为（E2E 锚点）

> 纯用户视角，用于生成独立 E2E 测试。

### 行为 1: 地图不再 404
1. 用户登录后打开 `/map` 页面
2. 页面不应出现「暂无聚类数据」（在有知识页时）
3. 控制台不应出现 `/cognitive/clusters` 的 404
4. 切换三个视图都应有内容或合理空状态

### 行为 2: 写作页 @提及可用
1. 用户打开写作页
2. 用户输入 `@`
3. 候选列表应出现知识页/目标项

## 边界条件
- [ ] 账号无知识页（空状态）
- [ ] 知识页数量很多（地图性能）
- [ ] 时间线「路路发现」无数据时不渲染卡片
- [ ] 移除 cluster 类型后无 TypeScript 编译错误
- [ ] 全量 grep 确认无遗留 `cognitive/clusters` 调用（**排除** `harmony/**` 构建产物与 `gateway/src/graphify-out/**` 缓存的误报）
- [ ] 时间线侧栏 wiki_page_id 过滤生效（含 `__inbox__` 未归类）
- [ ] 移除右键 CRUD / +新主题后无残留 handler 引用

## 修复方案（实现参考，非场景）

按「完全弃用」处理，不做兼容 wrapper。已确认两个产品决策：
- **决策A**：时间线左侧主题栏 → **改用知识页(topic)导航**（后端 `GET /api/v1/records?wiki_page_id=<id>` 已支持按知识页过滤，records.ts:77-86，无需后端改动；`wiki_page_id=__inbox__` 为未归类）
- **决策B**：写作页 structure-panel「相关主题」推荐 + 时间线右键「重命名/合并/删除」 + 「+新主题」→ **全部移除**（与「不手动分类、主题由 AI 编译」的产品理念冲突，且调的是已废弃接口）

1. **地图 `app/map/page.tsx`**：网状图/思维导图改用 `fetchTopics()`（TopicItem：wikiPageId/title/recordCount/activeGoals/level/parentId）；等高线维持 wiki-heatmap。节点大小用 recordCount/热度映射，分组改用 level/parent 而非聚类名首字。**节点详情（决策C）**：点击节点 → `router.push("/timeline?page=<wikiPageId>")` 跳转时间线并过滤该主题（复用 wiki_page_id 过滤）；**删除** `fetchClusterDetail`、`ExpandedNode`、`ClusterDetail` 相关的详情面板/语义缩放逻辑（成员/模式/矛盾在新模型无对应，由跳时间线看记录替代）。
2. **写作页 `app/write/page.tsx:156-171`**：@提及候选改用 fetchTopics + goals，删除 clusters 调用。
3. **时间线侧栏 `app/timeline/page.tsx`（决策A）**：`clusters` 状态改为 `topics`（fetchTopics）；`selectedCluster`(cluster id) → `selectedPageId`(wikiPageId)；records 查询参数 `notebook: selectedCluster` → `wiki_page_id: selectedPageId`；「全部」保持不传过滤。**支持 URL query `?page=<wikiPageId>` 初始化 selectedPageId**（供地图节点跳转）。**移除**右键 CRUD（contextMenu/handleContextAction/handleTopicContextMenu）与「+新主题」按钮（决策B）。详情面板 related-record match（:442 `clusters.find`）改用 topics 或移除。
4. **结构面板 `structure-panel.tsx`（决策B）**：移除整个 cluster 关联推荐功能（删除组件内 clusters 加载与关键词匹配，TopicItem 无 keywords，不降级保留）。
5. **`notes-timeline.tsx`**：「路路发现」改用 fetchTopics 排序取首个，替代 `stats.top_clusters`。
6. **`global-search.tsx`**：@候选改用 fetchTopics。
7. **`shared/lib/api/cognitive.ts`**：删除 ClusterSummary/ClusterMember/ClusterDetail 类型与 fetchClusters/fetchClusterDetail；从 CognitiveStats 移除 top_clusters。
8. **`shared/lib/api/goals.ts:113-119`**：删除 updateCluster/dissolveCluster（死代码，无消费者）。
9. 更新/移除相关测试中对 cluster 的引用（含 notes-timeline.test.tsx、notes-timeline-virtual.test.tsx 的 `top_clusters` mock）。

## 回归测试要求
- describe 块标注 `regression: fix-cluster-frontend-removal`
- 测试：地图页在有 topics 数据时渲染节点、无数据时空状态；全局 grep 断言无 `cognitive/clusters` 字符串残留（可作为 lint 式测试）

## 依赖
- topic-lifecycle.md（主题前端适配）
- cognitive-wiki-migration.md（废弃清单）
- 后端 `GET /api/v1/topics`、wiki-heatmap（已就绪）

## Implementation Phases (实施阶段)
- [ ] Phase 1: 地图页改用 topics/wiki-heatmap（最大改动）
- [ ] Phase 2: 时间线侧栏改 topic 导航（wiki_page_id 过滤）+ 移除右键 CRUD/+新主题
- [ ] Phase 3: 写作 @候选/全局搜索切 topics + 移除 structure-panel 推荐 + notes-timeline 路路发现切 topics
- [ ] Phase 4: 删除 cluster 类型与 CRUD 函数 + 清理测试 mock
- [ ] Phase 5: 全量 grep 验证（排除 harmony/graphify-out）+ E2E

## 备注
- updateCluster/dissolveCluster 已确认为死代码（无消费者），直接删除
- 时间线右键「重命名/合并/删除」、结构面板「相关主题」、「+新主题」属手动分类操作，与产品理念冲突，本 fix 一并移除（决策B）
- 本 fix 是认知 Wiki 迁移（cognitive-wiki-migration）在前端的收尾清理
