import type { DateTime } from "luxon";

const WEEKDAY_EN = ["", "MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];

interface BuildCardDataArgs {
  now: DateTime;
  lunarInfo: {
    lunarYear?: string;
    lunarMonth?: string;
    lunarDay?: string;
    zodiac?: string;
    recommends?: string[];
    avoids?: string[];
  } | null;
  strawResult: string | undefined;
  nextSpecialDay: { description: string } | null;
  daysUntilSpecialDay: number | null;
}

/**
 * 把當日資料打包成 generateMorningCard 需要的格式。
 */
function buildCardData({
  now,
  lunarInfo,
  strawResult,
  nextSpecialDay,
  daysUntilSpecialDay,
}: BuildCardDataArgs) {
  const dateStr = `${now.toFormat("yyyy.MM.dd")} ${WEEKDAY_EN[now.weekday] || ""}`.trim();

  const lunarYearLabel = lunarInfo
    ? `${(lunarInfo.lunarYear || "").replace("年", "")}${lunarInfo.zodiac || ""}年`
    : "";
  const lunarDay = lunarInfo
    ? `${lunarInfo.lunarMonth || ""}${lunarInfo.lunarDay || ""}`
    : "";

  const fortuneText = (strawResult || "").replace(/^\S+\s+/, "").trim();

  const isFestivalToday = Boolean(nextSpecialDay) && daysUntilSpecialDay === 0;

  return {
    dateStr,
    lunarYearLabel,
    lunarDay,
    festivalToday: isFestivalToday,
    festivalName: isFestivalToday ? nextSpecialDay!.description : null,
    countdownName:
      isFestivalToday || !nextSpecialDay ? null : nextSpecialDay.description,
    countdownDays: isFestivalToday ? null : daysUntilSpecialDay || null,
    fortuneText,
    recommends: lunarInfo?.recommends || [],
    avoids: lunarInfo?.avoids || [],
    serialNo: "0829",
  };
}

export = buildCardData;