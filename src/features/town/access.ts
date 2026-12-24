import { town, developersId } from "../../config";

const testerIds = (): string[] =>
  (process.env.TOWN_TESTER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * 全體開放了沒。開放後舊玩法導向 /鎮，改版規則（農場、魔王、任務…）一起生效。
 * TOWN_OPEN_TO_ALL=true 讓測試機器人不改設定檔就能看到開放後的樣子。
 */
export function isTownLive(): boolean {
  return !!town?.enabled && (town.openToAll || process.env.TOWN_OPEN_TO_ALL === "true");
}

/** 這位玩家現在能不能用逼逼鎮。全體開放前只有開發者與 TOWN_TESTER_IDS。 */
export function canUseTown(userId: string): boolean {
  if (!town?.enabled) return false;
  if (isTownLive()) return true;
  return developersId.includes(userId) || testerIds().includes(userId);
}
