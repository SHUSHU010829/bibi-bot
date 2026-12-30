import { town, developersId } from "../../config";

const testerIds = (): string[] =>
  (process.env.TOWN_TESTER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * 自動開鎮的時間（毫秒）。.env 的 TOWN_OPEN_AT 可以蓋過設定檔，臨時延後不用改程式；
 * 填不是日期的字（例如 never）就是不自動開。
 */
export function townOpenAt(): number | null {
  const at = Date.parse(process.env.TOWN_OPEN_AT || town?.openAt || "");
  return Number.isNaN(at) ? null : at;
}

function openTimePassed(): boolean {
  const at = townOpenAt();
  return at !== null && Date.now() >= at;
}

/**
 * 全體開放了沒。開放後舊玩法導向 /鎮，改版規則（農場、魔王、任務…）一起生效。
 * TOWN_OPEN_TO_ALL=true 讓測試機器人不改設定檔就能看到開放後的樣子。
 */
export function isTownLive(): boolean {
  return !!town?.enabled && (town.openToAll || process.env.TOWN_OPEN_TO_ALL === "true" || openTimePassed());
}

/** 這位玩家現在能不能用逼逼鎮。全體開放前只有開發者與 TOWN_TESTER_IDS。 */
export function canUseTown(userId: string): boolean {
  if (!town?.enabled) return false;
  if (isTownLive()) return true;
  return developersId.includes(userId) || testerIds().includes(userId);
}
