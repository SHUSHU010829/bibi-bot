// @ts-check
const fs = require("fs");
const path = require("path");
const { DateTime } = require("luxon");
const { DEFAULTS_DIR } = require("./dataPaths");

// 行事曆是唯讀資產：由 npm run update-calendar 寫回 repo、隨映像一起部署，
// 執行期沒有任何地方會改它。所以要讀隨映像帶進來的那份，不能走 DATA_DIR——
// DATA_DIR 是持久化 volume，只會在檔案不存在時 seed 一次，之後更新 repo 裡的
// 行事曆再部署也不會生效（舊的那份會一直留在 volume 裡）。
const CALENDAR_FILE = path.join(DEFAULTS_DIR, "calender.json");

function loadCalenderData() {
  try {
    if (fs.existsSync(CALENDAR_FILE)) {
      return JSON.parse(fs.readFileSync(CALENDAR_FILE, "utf8"));
    }
  } catch (error) {
    console.log(`[ERROR] 讀取 calender.json 時出錯：${error}`);
  }
  return null;
}

/**
 * 找出當日（含）之後第一個帶有 description 的日子，以及還有幾天。
 * 當天就是特殊日時，daysUntilSpecialDay 會是 0。
 *
 * @param {DateTime} now
 * @param {string} timezone
 * @returns {{ nextSpecialDay: object|null, daysUntilSpecialDay: number|null }}
 */
function findNextSpecialDay(now, timezone) {
  const searchDate = now.toFormat("yyyyMMdd");

  const calenderData = loadCalenderData();
  if (!calenderData) {
    return { nextSpecialDay: null, daysUntilSpecialDay: null };
  }

  const sortedSpecialDays = calenderData
    .filter(
      (data) =>
        data.description &&
        data.description.trim() !== "" &&
        data.date >= searchDate
    )
    .sort((a, b) => a.date.localeCompare(b.date));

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

module.exports = findNextSpecialDay;
