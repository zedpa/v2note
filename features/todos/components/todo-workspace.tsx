"use client";

import { useState, useCallback, useEffect } from "react";
// ViewMode type is exported for use by workspace-header
import { useTodoStore } from "../hooks/use-todo-store";
import { useViewedDates } from "../hooks/use-viewed-dates";
import type { TodoDTO } from "../lib/todo-types";
import { TimeView } from "./time-view";
import { ProjectView } from "./project-view";
import { TodoEditSheet } from "./todo-edit-sheet";

export type ViewMode = "time" | "project";

interface TodoWorkspaceProps {
  onOpenChat?: (message: string) => void;
  viewMode?: ViewMode;
  /** 注册刷新函数，供父组件调用（下拉刷新） */
  onRegisterRefresh?: (fn: () => Promise<boolean>) => void;
}

export function TodoWorkspace({ onOpenChat, viewMode = "time", onRegisterRefresh }: TodoWorkspaceProps) {
  const store = useTodoStore();

  // 注册刷新函数供父组件调用（下拉刷新）
  useEffect(() => {
    onRegisterRefresh?.(() => store.refresh());
  }, [onRegisterRefresh, store.refresh]);
  const { viewedDates, markViewed } = useViewedDates();
  const [editTodo, setEditTodo] = useState<TodoDTO | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [swipeOpenId, setSwipeOpenId] = useState<string | null>(null);

  const handlePress = useCallback((todo: TodoDTO) => {
    setEditTodo(todo);
    setEditOpen(true);
  }, []);

  const handleEditClose = useCallback(() => {
    setEditOpen(false);
    setEditTodo(null);
  }, []);

  if (store.loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-primary" />
      </div>
    );
  }

  if (store.error) {
    return (
      <div className="px-5 py-20 text-center">
        <div className="mb-2 text-sm text-muted-foreground">{store.error}</div>
        <button
          onClick={store.refresh}
          className="text-sm text-primary"
        >
          重试
        </button>
      </div>
    );
  }

  return (
    <div data-testid="todo-workspace">
      {viewMode === "time" ? (
        <TimeView
          selectedDate={store.selectedDate}
          onDateChange={store.setSelectedDate}
          timeSlotGroups={store.timeSlotGroups}
          onToggle={store.toggle}
          onPress={handlePress}
          onCreate={store.create}
          onPostpone={store.postpone}
          onRemove={store.remove}
          swipeOpenId={swipeOpenId}
          onSwipeOpenChange={setSwipeOpenId}
          projects={store.projects}
          allTodos={store.allTodos}
          viewedDates={viewedDates}
          onMarkViewed={markViewed}
        />
      ) : (
        <ProjectView
          projectGroups={store.projectGroups}
          onToggle={store.toggle}
          onPress={handlePress}
          onCreate={store.create}
          onPostpone={store.postpone}
          onRemove={store.remove}
          swipeOpenId={swipeOpenId}
          onSwipeOpenChange={setSwipeOpenId}
          projects={store.projects}
        />
      )}

      {/* 编辑 Sheet */}
      <TodoEditSheet
        key={editTodo?.id}
        todo={store.allTodos.find((todo) => todo.id === editTodo?.id) ?? null}
        open={editOpen}
        onClose={handleEditClose}
        onUpdate={store.update}
        onRemove={store.remove}
        onAskAI={onOpenChat}
      />
    </div>
  );
}
