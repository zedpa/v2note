import { parseScheduledTime, toLocalClockTime, toLocalDateStr } from "./date-utils";
import { localTzOffset } from "./time-slots";
import type { TodoDTO } from "./todo-types";

function formatLocalTimestamp(date: Date): string {
  const seconds = String(date.getSeconds()).padStart(2, "0");
  const fraction = date.getMilliseconds() ? `.${String(date.getMilliseconds()).padStart(3, "0")}` : "";
  return `${toLocalDateStr(date)}T${toLocalClockTime(date)}:${seconds}${fraction}${localTzOffset(date)}`;
}

export function getPostponedSchedule(
  todo: Pick<TodoDTO, "scheduled_start" | "scheduled_end">,
  now = new Date(),
): { scheduled_start: string; scheduled_end?: string } {
  const start = todo.scheduled_start ? parseScheduledTime(todo.scheduled_start) : null;
  const original = start && Number.isFinite(start.getTime()) ? start : null;
  const today = toLocalDateStr(now);
  const originalDay = original && toLocalDateStr(original);
  const next = new Date(`${originalDay && originalDay > today ? originalDay : today}T12:00:00`);
  next.setDate(next.getDate() + 1);
  next.setHours(
    original?.getHours() ?? 9,
    original?.getMinutes() ?? 0,
    original?.getSeconds() ?? 0,
    original?.getMilliseconds() ?? 0,
  );

  const fields: { scheduled_start: string; scheduled_end?: string } = { scheduled_start: formatLocalTimestamp(next) };
  if (original && todo.scheduled_end) {
    const end = parseScheduledTime(todo.scheduled_end);
    if (Number.isFinite(end.getTime())) {
      fields.scheduled_end = formatLocalTimestamp(new Date(end.getTime() + next.getTime() - original.getTime()));
    }
  }
  return fields;
}
