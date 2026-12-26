"use client";

import { useState, useEffect } from "react";
import { getDeviceId } from "@/shared/lib/device";
import type { NoteItem } from "@/shared/lib/types";
import { searchRecords } from "@/shared/lib/api/records";

export function useSearch(input: string) {
  const query = input.trim();
  const [completed, setCompleted] = useState<{ query: string; results: NoteItem[] } | null>(null);

  useEffect(() => {
    if (!query) return;
    let cancelled = false;

    const search = async () => {
      try {
        await getDeviceId();
        const records = await searchRecords(query);
        if (cancelled) return;

        const results: NoteItem[] = records.map((r: any) => {
          const dt = new Date(r.created_at);
          const date = `${dt.getMonth() + 1}月${dt.getDate()}日`;
          const time = `${dt.getHours().toString().padStart(2, "0")}:${dt.getMinutes().toString().padStart(2, "0")}`;

          return {
            id: r.id,
            title: r.summary?.title ?? "",
            short_summary: r.summary?.short_summary ?? "",
            tags: (r.tags ?? []).map((t: any) => t.name ?? t),
            hierarchy_tags: Array.isArray(r.hierarchy_tags) ? r.hierarchy_tags : [],
            date,
            time,
            location: r.location_text,
            status: r.status,
            duration_seconds: r.duration_seconds,
            audio_path: r.audio_path ?? null,
            file_url: r.file_url ?? null,
            file_name: r.file_name ?? null,
            created_at: r.created_at,
          };
        });

        setCompleted({ query, results });
      } catch {
        if (!cancelled) setCompleted({ query, results: [] });
      }
    };

    const timeout = setTimeout(search, 300);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
  }, [query]);

  const current = completed?.query === query ? completed : null;
  return { results: current?.results ?? [], loading: Boolean(query) && !current };
}
