import { DateTime } from "luxon";

const THURSDAY = 4;

export type Cycle = ReturnType<typeof cycleOf>;

// Kobo 的「一週99書單」每期涵蓋週四到下週三，URL 的週數等於該期週四所在的 ISO 週
// （例：2026-12-03 週四 → weekly-dd99-2026-w49）。
const cycleStart = (date: DateTime) => {
  const day = date.startOf("day");
  return day.minus({ days: (day.weekday - THURSDAY + 7) % 7 });
};

export const cycleOf = (date: DateTime) => {
  const start = cycleStart(date);
  const year = start.weekYear;
  const week = start.weekNumber;
  return {
    id: `${year}-w${week}`,
    year,
    week,
    start,
    end: start.plus({ days: 6 }),
  };
};

// 週數 1–9 不確定 Kobo 會不會補 0，兩種都試
export const blogUrls = (template: string, { year, week }: { year: number; week: number }) => {
  const variants = [String(week)];
  if (week < 10) variants.push(String(week).padStart(2, "0"));
  return variants.map((w) =>
    template.replace("{year}", String(year)).replace("{week}", w),
  );
};

// 頁面上只寫「12/03 週四」，年份從該期週四推回（跨年時 1 月要 +1 年）
export const resolveDate = (cycle: Cycle, month: number, day: number) => {
  let year = cycle.start.year;
  if (month < cycle.start.month) year += 1;
  const dt = DateTime.fromObject(
    { year, month, day },
    { zone: cycle.start.zoneName ?? undefined },
  );
  return dt.isValid ? dt.toISODate() : null;
};
