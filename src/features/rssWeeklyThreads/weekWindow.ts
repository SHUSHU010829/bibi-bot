import { DateTime } from "luxon";

/** 一週的區間（start 含、end 不含）與討論串名稱。 */
export interface WeekWindow {
  start: Date;
  end: Date;
  label: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

const weekStartFor = (date: Date, tz: string) =>
  DateTime.fromJSDate(date, { zone: tz }).startOf("week");

export const weekWindowsFor = (
  range?: { start?: Date; end?: Date } | null,
  tz = "Asia/Taipei",
): WeekWindow[] => {
  if (!range?.start || !range?.end) return [];
  const start = weekStartFor(range.start, tz);
  const endDt = DateTime.fromJSDate(range.end, { zone: tz });
  const windows: WeekWindow[] = [];
  let cursor = start;
  while (cursor <= endDt) {
    const winEnd = cursor.plus({ weeks: 1 });
    windows.push({
      start: cursor.toJSDate(),
      end: winEnd.toJSDate(),
      label: formatLabel(cursor),
    });
    cursor = winEnd;
  }
  return windows;
};

export const formatLabel = (startDt: DateTime) => {
  const endDt = startDt.plus({ days: 6 });
  return `周表 ${pad(startDt.month)}/${pad(startDt.day)} - ${pad(endDt.month)}/${pad(endDt.day)}`;
};

export const nextWeekWindow = (tz = "Asia/Taipei") => {
  const start = DateTime.now().setZone(tz).startOf("week").plus({ weeks: 1 });
  return {
    start: start.toJSDate(),
    end: start.plus({ weeks: 1 }).toJSDate(),
    label: formatLabel(start),
  };
};

export const currentWeekWindow = (tz = "Asia/Taipei") => {
  const start = DateTime.now().setZone(tz).startOf("week");
  return {
    start: start.toJSDate(),
    end: start.plus({ weeks: 1 }).toJSDate(),
    label: formatLabel(start),
  };
};
