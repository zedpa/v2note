import { api } from "../api";
import type { TodoDTO } from "@/features/todos/lib/todo-types";

/** 获取所有待办（完整类型，不手动映射） */
export async function listTodos(expectedUserId?: string): Promise<TodoDTO[]> {
  const path = "/api/v1/todos";
  return expectedUserId === undefined ? api.get(path) : api.get(path, expectedUserId);
}

/** 获取项目列表（level >= 1 的活跃目标/项目） */
export async function listProjects(expectedUserId?: string): Promise<TodoDTO[]> {
  const path = "/api/v1/goals";
  const data = expectedUserId === undefined ? await api.get<any[]>(path) : await api.get<any[]>(path, expectedUserId);
  return data.map((g) => ({
    ...g,
    text: g.title ?? g.text, // goals API 返回 title，统一为 text
  }));
}

/** 创建待办 */
export async function createTodo(fields: {
  text: string;
  record_id?: string;
  domain?: string;
  impact?: number;
  goal_id?: string;
  scheduled_start?: string;
  estimated_minutes?: number;
  priority?: number;
  parent_id?: string;
  level?: number;
  status?: string;
  reminder_before?: number | null;
  reminder_types?: string[] | null;
  recurrence_rule?: string | null;
  recurrence_end?: string | null;
}, expectedUserId?: string): Promise<{ id: string }> {
  const path = "/api/v1/todos";
  return expectedUserId === undefined ? api.post(path, fields) : api.post(path, fields, expectedUserId);
}

/** 更新待办 */
export async function updateTodo(
  id: string,
  fields: {
    text?: string;
    done?: boolean;
    scheduled_start?: string | null;
    scheduled_end?: string | null;
    estimated_minutes?: number | null;
    priority?: number;
    domain?: string;
    impact?: number;
    level?: number;
    status?: string;
    ai_actionable?: boolean;
    ai_action_plan?: string[];
    parent_id?: string | null;
    reminder_before?: number | null;
    reminder_types?: string[] | null;
    recurrence_rule?: string | null;
    recurrence_end?: string | null;
  },
  expectedUserId?: string,
): Promise<void> {
  const path = `/api/v1/todos/${id}`;
  if (expectedUserId === undefined) {
    await api.patch(path, fields);
  } else {
    await api.patch(path, fields, expectedUserId);
  }
}

/** 删除待办 */
export async function deleteTodo(id: string, expectedUserId?: string): Promise<void> {
  const path = `/api/v1/todos/${id}`;
  if (expectedUserId === undefined) {
    await api.delete(path);
  } else {
    await api.delete(path, undefined, expectedUserId);
  }
}
