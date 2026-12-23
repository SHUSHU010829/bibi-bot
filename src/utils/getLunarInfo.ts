import { SolarDay } from "tyme4ts";
import changeTraditional = require("./changeTraditional");
import logger = require("./logger");

interface LunarInfo {
  lunarDate: string;
  lunarYear: string;
  lunarMonth: string;
  lunarDay: string;
  zodiac: string;
  recommends: string[];
  avoids: string[];
}

/** 獲取農曆資訊（日期、宜忌）；失敗時回 null。 */
async function getLunarInfo(
  year: number,
  month: number,
  day: number,
): Promise<LunarInfo | null> {
  try {
    const solar = SolarDay.fromYmd(year, month, day);
    const lunar = solar.getLunarDay();
    const lunarMonth = lunar.getLunarMonth();
    const lunarYear = lunarMonth.getLunarYear();

    // 獲取干支和生肖
    const sixtyCycle = lunarYear.getSixtyCycle();
    const zodiac = sixtyCycle.getEarthBranch().getZodiac().toString();

    // 組合農曆日期顯示
    const lunarDateStr = `${sixtyCycle.toString()}年（${zodiac}） ${lunarMonth.getName()}${lunar.getName()}`;

    // 獲取宜忌
    const recommends = lunar.getRecommends().map((r) => r.toString());
    const avoids = lunar.getAvoids().map((a) => a.toString());

    // 轉換簡體字為繁體字
    const textToConvert = [
      lunarDateStr,
      sixtyCycle.toString() + "年",
      lunarMonth.getName(),
      lunar.getName(),
      zodiac,
      ...recommends,
      ...avoids,
    ].join("|");

    const convertedResult = await changeTraditional(textToConvert);

    // 如果轉換成功，使用繁體字；否則使用原始簡體字
    if (convertedResult && convertedResult.text) {
      const convertedParts = convertedResult.text.split("|");
      const [convertedLunarDate, convertedLunarYear, convertedLunarMonth, convertedLunarDay, convertedZodiac] = convertedParts;
      const convertedRecommends = convertedParts.slice(5, 5 + recommends.length);
      const convertedAvoids = convertedParts.slice(5 + recommends.length);

      return {
        lunarDate: convertedLunarDate,
        lunarYear: convertedLunarYear,
        lunarMonth: convertedLunarMonth,
        lunarDay: convertedLunarDay,
        zodiac: convertedZodiac,
        recommends: convertedRecommends,
        avoids: convertedAvoids,
      };
    }

    // 轉換失敗，返回簡體字版本
    return {
      lunarDate: lunarDateStr,
      lunarYear: sixtyCycle.toString() + "年",
      lunarMonth: lunarMonth.getName(),
      lunarDay: lunar.getName(),
      zodiac: zodiac,
      recommends: recommends,
      avoids: avoids,
    };
  } catch (error) {
    logger.error(`獲取農曆資訊失敗：${error}`);
    return null;
  }
}

export = getLunarInfo;