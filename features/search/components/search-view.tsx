"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { ArrowLeft, Search, X } from "lucide-react";
import { useSearch } from "@/features/search/hooks/use-search";
import { NoteCard } from "@/features/notes/components/note-card";
import type { Note } from "@/features/notes/components/note-card";
import { useNoteDetail } from "@/features/notes/hooks/use-note-detail";
import { SwipeBack } from "@/shared/components/swipe-back";
import { useBackHandler } from "@/shared/hooks/use-back-handler";

interface SearchViewProps {
  onClose: () => void;
}

export function SearchView({ onClose }: SearchViewProps) {
  const [input, setInput] = useState("");
  const [recordId, setRecordId] = useState<string | null>(null);
  const { results, loading } = useSearch(input);
  const inputRef = useRef<HTMLInputElement>(null);
  const closeRecord = useCallback(() => setRecordId(null), []);
  useBackHandler(recordId ? closeRecord : null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const displayNotes: Note[] = results.map((n) => ({
    id: n.id,
    title: n.title,
    tags: n.tags,
    hierarchy_tags: n.hierarchy_tags,
    summary: n.short_summary,
    date: n.date,
    time: n.time,
    location: n.location ?? undefined,
    type: "diary" as const,
  }));

  return (
    <>
      <div inert={recordId !== null} className={recordId ? "invisible" : undefined}>
        <SwipeBack onClose={onClose}>
          {/* Search bar */}
          <div className="sticky top-0 bg-background/80 backdrop-blur-xl z-10 pt-safe border-b border-border/50">
            <div className="p-4 flex items-center gap-3">
              <button type="button" onClick={onClose} aria-label="返回" className="p-2 rounded-xl bg-secondary">
                <ArrowLeft className="w-5 h-5 text-muted-foreground" />
              </button>
              <div className="flex-1 relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <input
                  ref={inputRef}
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="搜索笔记..."
                  inputMode="search"
                  enterKeyHint="search"
                  className="w-full pl-9 pr-8 py-2.5 rounded-xl bg-secondary text-sm text-foreground placeholder:text-muted-foreground outline-none"
                />
                {input && (
                  <button
                    type="button"
                    onClick={() => setInput("")}
                    aria-label="清除搜索"
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1"
                  >
                    <X className="w-4 h-4 text-muted-foreground" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="px-4 py-4">
            {loading && (
              <div className="flex items-center justify-center py-8">
                <div className="w-5 h-5 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
              </div>
            )}

            {!loading && input && results.length === 0 && (
              <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
                <p className="text-sm">未找到相关笔记</p>
              </div>
            )}

            {!loading && !input && (
              <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
                <Search className="w-8 h-8 mb-3 opacity-30" />
                <p className="text-sm">输入关键词搜索笔记</p>
              </div>
            )}

            {!loading && displayNotes.length > 0 && (
              <div>
                <p className="text-xs text-muted-foreground mb-4">
                  找到 {displayNotes.length} 条结果
                </p>
                {displayNotes.map((note, i) => (
                  <NoteCard
                    key={note.id}
                    note={note}
                    isLast={i === displayNotes.length - 1}
                    onClick={() => setRecordId(note.id)}
                  />
                ))}
              </div>
            )}
          </div>
        </SwipeBack>
      </div>
      {recordId && <SearchRecord recordId={recordId} onClose={closeRecord} />}
    </>
  );
}

function SearchRecord({ recordId, onClose }: { recordId: string; onClose: () => void }) {
  const { detail, loading, error, refetch } = useNoteDetail(recordId);
  const text = detail?.transcript?.text || detail?.summary?.short_summary;

  return (
    <SwipeBack onClose={onClose}>
      <header className="sticky top-0 z-10 bg-background/80 backdrop-blur-xl border-b border-border/50 pt-safe">
        <div className="flex items-center gap-3 p-4">
          <button type="button" onClick={onClose} aria-label="返回搜索结果" className="p-2 rounded-xl bg-secondary">
            <ArrowLeft className="w-5 h-5 text-muted-foreground" />
          </button>
          <h1 className="text-base font-semibold text-foreground">原文</h1>
        </div>
      </header>
      <div className="px-4 py-6">
        {loading || (!detail && !error) ? (
          <p role="status" className="text-sm text-muted-foreground">加载原文…</p>
        ) : error ? (
          <div className="flex items-center gap-3 text-sm">
            <p role="alert" className="text-muted-foreground">原文加载失败</p>
            <button type="button" onClick={refetch} className="rounded-lg bg-secondary px-3 py-2">重试</button>
          </div>
        ) : (
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">{text || "暂无原文"}</p>
        )}
      </div>
    </SwipeBack>
  );
}
