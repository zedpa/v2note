import { describe, it, expect } from "vitest";
import {
  parseCalendarDate, timestampToLocalCalendarDate, toUtcCalendarDate,
  toLocalCalendarDate, getCalendarWeek, calendarDaysBetween,
} from "./calendar-date";

describe("日历日期与记录时刻", () => {
  it("日记保留写下的日期，时间戳按设备所在的日期归组", () => {
    const written = "2024-02-29T23:11:00-07:00";
    expect(toUtcCalendarDate(parseCalendarDate(written)!)).toBe("2024-02-29");
    expect(timestampToLocalCalendarDate("2024-02-29")).toBe("2024-02-29");
    const local = new Date(2026, 0, 1, 0, 1);
    expect(timestampToLocalCalendarDate(local.toISOString())).toBe("2026-01-01");
    expect(toLocalCalendarDate(new Date(2025, 11, 31, 23, 59))).toBe("2025-12-31");
  });
  it.each(["2026-02-29", "2026-02-30T00:00:00Z", "2026-04-20T27:55:00Z", "2026-13-12", "bad"])(
    "无效输入 %s 不自动归入其他一天", text => {
      expect(parseCalendarDate(text)).toBeNull();
      expect(timestampToLocalCalendarDate(text)).toBeNull();
    });
  it("跨年周从周一到周日，换夏令时不跨错天", () => {
    expect(getCalendarWeek(parseCalendarDate("2021-01-01")!)).toEqual({
      start: "2020-12-28", end: "2021-01-03", weekNum: 53,
    });
    expect(getCalendarWeek(parseCalendarDate("2021-01-04")!).weekNum).toBe(1);
    expect(calendarDaysBetween(parseCalendarDate("2026-03-09")!, parseCalendarDate("2026-03-08")!)).toBe(1);
  });
});
