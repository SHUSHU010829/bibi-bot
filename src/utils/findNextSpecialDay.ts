import fs = require("fs");
import path = require("path");
import { DateTime } from "luxon";
import { DEFAULTS_DIR } from "./dataPaths";
import logger = require("./logger");

// 行事曆是唯讀資產：由 npm run update-calendar 寫回 repo、隨映像一起部署，
// 執行期沒有任何地方會改它。所以要讀隨映像帶進來的那份，不能走 DATA_DIR——
// DATA_DIR 是持久化 volume，只會在檔案不存在時 seed 一次，之後更新 repo 裡的
// 行事曆再部署也不會生效（舊的那份會一直留在 volume 裡）。
const CALENDAR_FILE = path.join(DEFAULTS_DIR, "calender.json");

interface CalendarDay {
  date: string;
  week: string;
  isHoliday: boolean;
  description: string;
}

function loadCalenderData(): CalendarDay[] | null {
  try {
    if (fs.existsSync(CALENDAR_FILE)) {
      return JSON.parse(fs.readFileSync(CALENDAR_FILE, "utf8"));
    }
  } catch (error) {
    logger.error(`讀取 calender.json 時出錯：${error}`);
  }
  return null;
}

// 兩個欄位同進同出：沒有下一個特殊日時兩個都是 null，呼叫端靠 nextSpecialDay 判斷。
type NextSpecialDay =
  | { nextSpecialDay: null; daysUntilSpecialDay: null }
  | { nextSpecialDay: CalendarDay; daysUntilSpecialDay: number };

/** 找出當日（含）之後第一個帶有 description 的日子，以及還有幾天。當天就是特殊日時會是 0。 */
function findNextSpecialDay(now: DateTime, timezone: string): NextSpecialDay {
  const searchDate = now.toFormat("yyyyMMdd");

  const calenderData = loadCalenderData();
  if (!calenderData) {
    return { nextSpecialDay: null, daysUntilSpecialDay: null };
  }

  const sortedSpecialDays = calenderData
    .filter(
      (data: CalendarDay) =>
        data.description &&
        data.description.trim() !== "" &&
        data.date >= searchDate
    )
    .sort((a: CalendarDay, b: CalendarDay) => a.date.localeCompare(b.date));

  if (sortedSpecialDays.length === 0) {
    return { nextSpecialDay: null, daysUntilSpecialDay: null };
  }

  const nextSpecialDay = sortedSpecialDays[0];
  const specialDate = DateTime.fromFormat(nextSpecialDay.date, "yyyyMMdd", {
    zone: timezone,
  });
  const daysUntilSpecialDay = Math.round(
    specialDate.diff(now.startOf("day"), "days").days
  );

  return { nextSpecialDay, daysUntilSpecialDay };
}

export = findNextSpecialDay;