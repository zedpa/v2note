import { expect, it } from "vitest";
import { getPostponedSchedule } from "./postpone-schedule";

const today = new Date(2026, 11, 22, 20);
it.each([
  ["2026-12-11T09:15:00", "2026-12-23T09:15:00"],
  ["2026-12-22T07:10:00", "2026-12-23T07:10:00"],
  ["2026-12-25T14:00:00", "2026-12-26T14:00:00"],
  ["2026-12-31T16:59:00", "2027-01-01T16:59:00"],
  ["2028-02-28", "2028-02-29T00:00:00"],
])("推迟 %s 应保持本地时间且不会提前", (start, next) => {
  const fields = getPostponedSchedule({ scheduled_start: start, scheduled_end: null }, today);
  expect(new Date(fields.scheduled_start)).toEqual(new Date(next));
});

it("跨午夜的计划保持实际时长", () => {
  const fields = getPostponedSchedule({
    scheduled_start: "2026-12-25T23:40:00", scheduled_end: "2026-12-26T00:20:00",
  }, today);
  expect(new Date(fields.scheduled_end!)).toEqual(new Date(2026, 11, 27, 0, 20));
});
