'use client'

import { useState, useEffect, useCallback, type MouseEvent } from 'react'
import { fetchTopics, type TopicItem } from '@/shared/lib/api/topics'
import { listRecords, getRecord } from '@/shared/lib/api/records'
import { PCLayout } from '@/components/layout/pc-layout'
import { captureStore } from '@/shared/lib/capture-store'
import { mergeTimeline, type TimelineRow } from '@/shared/lib/timeline-merge'
import { toLocalDateStr } from '@/features/todos/lib/date-utils'
// §7.4: 账号视图隔离
import { filterCapturesByAccountView } from '@/shared/lib/account-view-filter'
import { peekGuestBatchId } from '@/shared/lib/guest-session'
import { getCurrentUser } from '@/shared/lib/auth'

type FilterType = '全部' | '语音' | '文字' | '图片' | '带文件'

const INPUT_ICONS: Record<string, string> = {
  voice: '🎙',
  text: '✏️',
  image: '📷',
  file: '📎',
}

function getInputIcon(source?: string): string {
  if (!source) return '✏️'
  return INPUT_ICONS[source] ?? '✏️'
}

function formatTime(dateStr: string): string {
  const d = new Date(dateStr)
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

export default function TimelinePage() {
  // 决策A：左侧主题栏改用知识页（topic）导航
  const [topics, setTopics] = useState<TopicItem[]>([])
  // selectedPageId 为知识页 wikiPageId（null 表示「全部」）
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null)
  const [records, setRecords] = useState<any[]>([])
  const [selectedRecord, setSelectedRecord] = useState<any | null>(null)
  const [loadingTopics, setLoadingTopics] = useState(true)
  const [loadingRecords, setLoadingRecords] = useState(false)
  const [filter, setFilter] = useState<FilterType>('全部')
  const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set())
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')

  // 支持地图节点跳转：URL query ?page=<wikiPageId> 初始化 selectedPageId
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const page = params.get('page')
    if (page) setSelectedPageId(page)
  }, [])

  useEffect(() => {
    fetchTopics()
      .then(setTopics)
      .catch(() => {})
      .finally(() => setLoadingTopics(false))
  }, [])

  // §7.4: 账号身份变化（登录/登出）时重新加载，避免视图显示旧账号数据
  const [authGen, setAuthGen] = useState(0)
  useEffect(() => {
    const handler = () => setAuthGen((g) => g + 1)
    window.addEventListener('auth:user-changed', handler)
    return () => window.removeEventListener('auth:user-changed', handler)
  }, [])

  useEffect(() => {
    // Phase 6（spec §1.2）：本地 + 服务端并发拉取 → 三角桥去重合并
    // regression: fix-cold-resume-silent-loss
    let cancelled = false
    setLoadingRecords(true)
    setSelectedRecord(null)

    const loadBoth = async () => {
      const localPromise = captureStore
        .listByKind('diary', 200)
        .catch(() => [])
      // 决策A：按知识页（wiki_page_id）过滤；__inbox__ 表示未归类
      const serverPromise = listRecords({
        limit: 50,
        wiki_page_id: selectedPageId ?? undefined,
      }).catch(() => [] as any[])

      const [localAll, serverRecords] = await Promise.all([
        localPromise,
        serverPromise,
      ])
      if (cancelled) return

      // §7.4: 跨账号严格隔离
      const viewCtx = {
        currentUserId: getCurrentUser()?.id ?? null,
        currentSessionBatchId: peekGuestBatchId(),
      }
      const isolated = filterCapturesByAccountView(localAll, viewCtx)
      // 选中具体知识页时，本地未同步草稿尚未被 AI 归类（无 wiki_page_id），
      // 不应出现在该知识页视图中；仅「全部」时展示本地草稿。
      const local = selectedPageId ? [] : isolated

      const merged: TimelineRow[] = mergeTimeline(local, serverRecords, {
        // M1：防 strict-mode 双触发 + worker 竞争覆盖：只在 fresh.syncStatus !== 'synced' 时 update。
        // 不是完整的 race 解决（见 defer M9），但挡住常见的双触发场景。
        onAckRecovered: async (localId, serverId) => {
          try {
            const fresh = await captureStore.get(localId)
            if (!fresh || fresh.syncStatus === 'synced') return
            await captureStore.update(localId, {
              syncStatus: 'synced',
              serverId,
              syncingAt: null,
            })
          } catch {
            // 吞掉异常（update 失败不影响本轮渲染）
          }
        },
      })

      setRecords(merged as any[])
      setLoadingRecords(false)
    }

    loadBoth()

    return () => {
      cancelled = true
    }
  }, [selectedPageId, authGen])

  const handleRecordClick = useCallback(async (id: string) => {
    try {
      const detail = await getRecord(id)
      setSelectedRecord(detail)
    } catch {
      // ignore
    }
  }, [])

  const toggleExpand = useCallback((id: string, e: MouseEvent) => {
    e.stopPropagation()
    setExpandedCards((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  // 决策B：右键「重命名/合并/删除」与「+新主题」已移除
  // （手动分类与产品理念冲突，主题由 AI 编译为 Wiki Page 自然涌现）

  const filteredRecords = records.filter((r) => {
    if (filter === '语音' && r.source !== 'voice') return false
    if (filter === '文字' && r.source !== 'text') return false
    if (filter === '图片' && r.source !== 'image') return false
    if (filter === '带文件' && !(r.attachments?.length > 0 || r.source === 'file')) return false
    // M2：时区契约——将 r.created_at（UTC ISO）转为本地 YYYY-MM-DD，
    // 与 dateFrom/dateTo（date input 本身即本地日期）直接字符串比较。
    // 禁止 new Date(dateTo + 'T23:59:59') 这种裸时间字符串（见 CLAUDE.md）。
    if ((dateFrom || dateTo) && r.created_at) {
      const localDate = toLocalDateStr(new Date(r.created_at))
      if (dateFrom && localDate < dateFrom) return false
      if (dateTo && localDate > dateTo) return false
    }
    return true
  })

  return (
    <PCLayout>
    <div className="h-dvh bg-cream flex">
      {/* Left: 知识页（topic）导航 — 决策A */}
      <aside className="w-[200px] shrink-0 border-r border-brand-border overflow-y-auto bg-sand">
        <div className="p-3">
          <h2 className="text-xs font-display text-bark/50 uppercase tracking-wider mb-2">主题</h2>
          <button
            onClick={() => setSelectedPageId(null)}
            className={`w-full text-left px-2 py-1.5 rounded text-sm transition-colors duration-200 ease-out ${
              selectedPageId === null ? 'bg-cream text-bark font-bold' : 'text-bark/70 hover:bg-sand/50'
            }`}
          >
            全部
          </button>
          {/* 未整理入口（regression: fix-tech-debt-cleanup）：
              __inbox__ 为后端既有契约（records.ts 未归类过滤），
              常驻显示避免布局跳动，命名与移动端 sidebar-drawer 对齐 */}
          <button
            onClick={() => setSelectedPageId('__inbox__')}
            className={`w-full text-left px-2 py-1.5 rounded text-sm transition-colors duration-200 ease-out ${
              selectedPageId === '__inbox__' ? 'bg-cream text-bark font-bold' : 'text-bark/70 hover:bg-sand/50'
            }`}
          >
            未整理
          </button>
          {loadingTopics ? (
            <p className="text-xs text-bark/40 px-2 py-4">加载中…</p>
          ) : (
            topics.map((t) => (
              <button
                key={t.wikiPageId}
                onClick={() => setSelectedPageId(t.wikiPageId)}
                className={`w-full text-left px-2 py-1.5 rounded text-sm transition-colors duration-200 ease-out ${
                  selectedPageId === t.wikiPageId ? 'bg-cream text-bark font-bold' : 'text-bark/70 hover:bg-sand/50'
                }`}
              >
                <span className="flex items-center gap-1">
                  <span className="block truncate">{t.title}</span>
                  {t.hasActiveGoal && (
                    <span className="inline-block w-1.5 h-1.5 rounded-full bg-deer shrink-0" />
                  )}
                </span>
                <span className="text-xs text-bark/40">{t.recordCount} 条</span>
              </button>
            ))
          )}
        </div>
      </aside>

      {/* Center: Diary Card Flow */}
      <main className="flex-1 min-w-0 overflow-y-auto">
        <div className="p-4">
          {/* Filter bar */}
          <div className="flex items-center gap-2 mb-4 flex-wrap">
            {(['全部', '语音', '文字', '图片', '带文件'] as FilterType[]).map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 py-1 rounded-full text-xs transition-colors duration-200 ease-out ${
                  filter === f
                    ? 'bg-deer text-white'
                    : 'bg-sand/60 text-bark/60 hover:bg-sand'
                }`}
              >
                {f}
              </button>
            ))}
            <span className="mx-1 text-bark/30">|</span>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="px-2 py-1 rounded text-xs bg-sand/60 text-bark/60 border-none outline-none"
              placeholder="开始日期"
            />
            <span className="text-xs text-bark/40">—</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="px-2 py-1 rounded text-xs bg-sand/60 text-bark/60 border-none outline-none"
              placeholder="结束日期"
            />
          </div>

          {loadingRecords ? (
            <p className="text-sm text-bark/40">加载中…</p>
          ) : filteredRecords.length === 0 ? (
            <p className="text-sm text-bark/40">暂无记录</p>
          ) : (
            <ul>
              {filteredRecords.map((r: any) => {
                const isExpanded = expandedCards.has(r.id)
                return (
                  <li key={r.id} className="mb-3">
                    <button
                      onClick={() => handleRecordClick(r.id)}
                      className={`w-full text-left px-4 py-4 rounded-lg border border-brand-border transition-all duration-200 ease-out hover:shadow-sm ${
                        selectedRecord?.id === r.id
                          ? 'bg-sand text-bark shadow-sm'
                          : 'bg-white text-bark/80 hover:bg-sand/50'
                      }`}
                    >
                      {/* Header: avatar + username + timestamp + input icon */}
                      <div className="flex items-center gap-2 mb-1.5">
                        <div className="w-6 h-6 rounded-full bg-deer/20 flex items-center justify-center text-xs font-medium text-bark">
                          Z
                        </div>
                        <span className="text-xs font-medium text-bark/70">Zed</span>
                        {r.created_at && (
                          <span className="text-xs text-bark/40">
                            {formatTime(r.created_at)}
                          </span>
                        )}
                        {r.location_text?.startsWith('via ') && (
                          <span className="text-xs text-bark/50 bg-bark/5 px-1.5 py-0.5 rounded">
                            {r.location_text.replace('via ', '')}
                          </span>
                        )}
                        <span className="ml-auto text-sm">{getInputIcon(r.source)}</span>
                      </div>

                      {/* Body text */}
                      <p
                        className={`font-body text-sm leading-relaxed ${isExpanded ? '' : 'line-clamp-4'}`}
                        onClick={(e) => toggleExpand(r.id, e)}
                      >
                        {typeof r.content === 'string' ? r.content : r.transcript?.text || r.summary?.short_summary || r.short_summary || r.source || r.id}
                      </p>

                      {/* Media preview */}
                      {r.source === 'image' && r.image_url && (
                        <div className="mt-2">
                          <img src={r.image_url} alt="" className="rounded max-h-40 object-cover" />
                        </div>
                      )}
                      {(r.source === 'file' || r.attachments?.length > 0) && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {(r.attachments ?? []).map((a: any, i: number) => (
                            <span key={i} className="inline-flex items-center gap-1 px-2 py-1 bg-sand/60 rounded text-xs text-bark/60">
                              📎 {a.name || `文件 ${i + 1}`}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Bottom: topic tags + comment count + relation count */}
                      <div className="flex items-center gap-2 mt-2 text-xs text-bark/50">
                        {r.tags?.length > 0 && (
                          <div className="flex gap-1 flex-wrap">
                            {/* tags 为 { id, name } 对象数组（与后端 GET /api/v1/records 契约一致）；
                                regression: fix-timeline-tags-crash — 禁止直接渲染对象，必须取 .name */}
                            {r.tags.map((t: { id: string; name: string }, i: number) => (
                              <span key={t.id ?? i} className="px-1.5 py-0.5 bg-sand rounded text-[#6B5E52]">
                                {t.name}
                              </span>
                            ))}
                          </div>
                        )}
                        <span className="ml-auto flex items-center gap-2">
                          <span>💬 {r.comment_count ?? 0}</span>
                          <span>🔗 {r.relation_count ?? 0}</span>
                        </span>
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </main>

      {/* Right: Focus Sidebar (hidden by default, appears on diary click) */}
      <aside
        className={`w-[320px] shrink-0 border-l border-brand-border overflow-y-auto bg-sand transition-all duration-200 ease-out ${
          selectedRecord ? 'translate-x-0 opacity-100' : 'translate-x-full opacity-0 hidden'
        }`}
      >
        {selectedRecord && (
          <div className="p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-display text-bark/50 uppercase tracking-wider">详情</h2>
              <button
                onClick={() => setSelectedRecord(null)}
                className="text-bark/40 hover:text-bark text-sm transition-colors duration-200 ease-out"
              >
                ✕
              </button>
            </div>
            <div className="space-y-4 text-sm text-bark">
              {/* 📝 Full original text */}
              <section>
                <h3 className="text-xs font-semibold text-bark/50 mb-1">📝 原始记录</h3>
                {selectedRecord.content && (
                  <p className="whitespace-pre-wrap text-bark/80 leading-relaxed">
                    {selectedRecord.content}
                  </p>
                )}
                {/* Voice playback */}
                {selectedRecord.source === 'voice' && (
                  <div className="flex items-center gap-2 p-2 bg-sand/50 rounded-lg mt-2">
                    <span>🎙</span>
                    {selectedRecord.audio_url ? (
                      <audio controls className="flex-1 h-8" src={selectedRecord.audio_url}>
                        <track kind="captions" />
                      </audio>
                    ) : (
                      <span className="text-xs text-bark/40">语音回放（暂未可用）</span>
                    )}
                  </div>
                )}
              </section>

              {/* 📎 Attachments */}
              {selectedRecord.attachments?.length > 0 && (
                <section>
                  <h3 className="text-xs font-semibold text-bark/50 mb-1">📎 附件</h3>
                  <ul className="space-y-1">
                    {selectedRecord.attachments.map((a: any, i: number) => (
                      <li key={i} className="text-xs text-deer underline truncate">
                        📎 {a.name || a.url || `附件 ${i + 1}`}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {/* 🔗 Related records with percentage bars */}
              {selectedRecord.relations?.length > 0 && (
                <section>
                  <h3 className="text-xs font-semibold text-bark/50 mb-1">🔗 相关记录</h3>
                  <ul className="space-y-2">
                    {selectedRecord.relations.map((rel: any, i: number) => (
                      <li key={i} className="text-xs">
                        <div className="flex justify-between mb-0.5">
                          <span className="truncate text-bark/70">{rel.summary || rel.id}</span>
                          <span className="text-bark/40 shrink-0 ml-1">{Math.round((rel.score ?? 0) * 100)}%</span>
                        </div>
                        <div className="w-full h-1.5 bg-sand rounded-full overflow-hidden">
                          <div
                            className="h-full bg-sky/20 rounded-full"
                            style={{ width: `${Math.round((rel.score ?? 0) * 100)}%` }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {/* 📂 Belonging topic/goal */}
              <section>
                {selectedRecord.notebook && (
                  <div className="text-xs text-bark/60">
                    <span className="font-semibold text-bark/50">📂 所属主题：</span>
                    <button
                      onClick={() => {
                        // 优先用记录自带的 wiki_page_id 过滤；否则按知识页标题匹配
                        const pageId =
                          selectedRecord.wiki_page_id ??
                          topics.find((t) => t.title === selectedRecord.notebook)?.wikiPageId ??
                          null
                        if (pageId) setSelectedPageId(pageId)
                      }}
                      className="text-deer underline hover:text-deer/80 transition-colors duration-200 ease-out"
                    >
                      {selectedRecord.notebook}
                    </button>
                  </div>
                )}
                {selectedRecord.goal && (
                  <div className="text-xs text-bark/60 mt-1">
                    <span className="font-semibold text-bark/50">🎯 关联目标：</span>
                    {selectedRecord.goal}
                  </div>
                )}
              </section>

              {/* Metadata */}
              <dl className="space-y-2 text-xs text-bark/60">
                {selectedRecord.status && (
                  <div>
                    <dt className="text-bark/40">状态</dt>
                    <dd>{selectedRecord.status}</dd>
                  </div>
                )}
                {selectedRecord.source && (
                  <div>
                    <dt className="text-bark/40">来源</dt>
                    <dd>{selectedRecord.source}</dd>
                  </div>
                )}
                {selectedRecord.location_text && (
                  <div>
                    <dt className="text-bark/40">位置</dt>
                    <dd>{selectedRecord.location_text}</dd>
                  </div>
                )}
                {selectedRecord.created_at && (
                  <div>
                    <dt className="text-bark/40">创建时间</dt>
                    <dd>{new Date(selectedRecord.created_at).toLocaleString('zh-CN')}</dd>
                  </div>
                )}
                {selectedRecord.tags?.length > 0 && (
                  <div>
                    <dt className="text-bark/40">标签</dt>
                    <dd className="flex flex-wrap gap-1 mt-1">
                      {/* regression: fix-timeline-tags-crash — 详情面板标签同样为对象数组，取 .name */}
                      {selectedRecord.tags.map((t: { id: string; name: string }, i: number) => (
                        <span key={t.id ?? i} className="px-1.5 py-0.5 bg-sand rounded text-bark/70">
                          {t.name}
                        </span>
                      ))}
                    </dd>
                  </div>
                )}
              </dl>

              {/* 💬 Chat button */}
              <button className="w-full mt-2 py-2 rounded-lg bg-deer/10 text-deer text-sm font-medium hover:bg-deer/20 transition-colors duration-200 ease-out">
                💬 和路路聊聊这条记录
              </button>
            </div>
          </div>
        )}
      </aside>
    </div>
    </PCLayout>
  )
}
