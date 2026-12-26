# 念念有路

用文字或语音随手记录，在日记和待办之间回看想法、安排下一步。

## 交互实验室

[打开本地工作台](http://127.0.0.1:3358/studio)。可搜索场景、切换手机宽度、试听音效、保存反馈。复制反馈会附带当前设置和复现链接。模拟数据与真实账号隔离。

首次在已安装依赖的环境运行 `pnpm lab:build`，然后用 `pnpm lab` 启动。重新编译后刷新页面。运行 `pnpm lab:test` 可验证所有登记场景。Node.js 22、Chrome 和 pnpm 10 为本轮已验证环境。

[仓库审查评分卡](reports/context/index.html) · [产品目标](GOAL.md) · [验收记录](docs/plans/restart-progress.md)

## 快速开始

### 1. 环境准备

- Node.js 22
- pnpm 10
- PostgreSQL 14+

### 2. 安装依赖

```bash
pnpm install
cd gateway && pnpm install
```

### 3. 配置环境变量

前端（根目录 `.env.local`）：

```env
NEXT_PUBLIC_GATEWAY_URL=ws://localhost:3001
```

网关（`gateway/.env`，可由 `gateway/.env.example` 复制）：

```env
RDS_HOST=localhost
RDS_DATABASE=v2note
RDS_USER=postgres
RDS_PASSWORD=your-password
RDS_PORT=5432
RDS_SSL=false

DASHSCOPE_API_KEY=your-dashscope-api-key
AI_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1
AI_MODEL=qwen-plus
GATEWAY_PORT=3001
```

可选 OSS（音频存储）：

```env
OSS_REGION=...
OSS_ACCESS_KEY_ID=...
OSS_ACCESS_KEY_SECRET=...
OSS_BUCKET=...
```

### 4. 初始化数据库

按顺序执行：

1. `gateway/schema.sql`
2. `supabase/migrations/001_initial_schema.sql` 到 `supabase/migrations/007_time_management.sql`

### 5. 启动服务

终端 A（网关）：

```bash
pnpm gateway
```

终端 B（前端）：

```bash
pnpm dev
```

访问：

- Web: `http://localhost:3000`
- Gateway Health: `http://localhost:3001/health`
- Gateway REST: `http://localhost:3001/api/v1/`
- Gateway WS: `ws://localhost:3001`

## 常用命令（应用内）

来自 `features/commands/lib/commands.json`：

- `/todos` 待办日记卡
- `/today-todo` 今日甘特图
- `/review` 复盘对话
- `/search` 搜索笔记
- `/skills` 技能管理
- `/stats` 统计看板
- `/profile` AI 画像编辑
- `/settings` 设置编辑
- `/ideas` 灵感列表
- `/memory` 记忆查看
- `/help` 帮助
