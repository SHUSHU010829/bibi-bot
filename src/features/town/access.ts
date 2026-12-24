import { town, developersId } from "../../config";

const testerIds = (): string[] =>
  (process.env.TOWN_TESTER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** 這位玩家現在能不能用逼逼鎮。全體開放前只有開發者與 TOWN_TESTER_IDS。 */
export function canUseTown(userId: string): boolean {
  if (!town?.enabled) return false;
  if (town.openToAll) return true;
  return developersId.includes(userId) || testerIds().includes(userId);
}
