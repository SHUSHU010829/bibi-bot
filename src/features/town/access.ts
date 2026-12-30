import { DateTime } from "luxon";
import { town, developersId } from "../../config";

const testerIds = (): string[] =>
  (process.env.TOWN_TESTER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * 自動開鎮的時間（毫秒）。.env 的 TOWN_OPEN_AT 可以蓋過設定檔，臨時延後不用改程式；
 * 填 never 或格式不對就是不自動開。
 */
export function townOpenAt(): number | null {
  return parseOpenAt(openAtSetting());
}

const openAtSetting = (): string => (process.env.TOWN_OPEN_AT || town?.openAt || "").trim();

/** 一定要有時區：少了時區會照主機時區解讀，差 8 小時。其他寫法一律不收，免得被猜成別的日期。 */
const OPEN_AT_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/;

export function parseOpenAt(raw: string): number | null {
  if (!OPEN_AT_FORMAT.test(raw)) return null;
  const at = DateTime.fromISO(raw);
  return at.isValid ? at.toMillis() : null;
}

/** 設定填了但看不懂。never 與留空是刻意不開，不算錯。 */
export function badOpenAtSetting(): string | null {
  const raw = openAtSetting();
  return raw && raw !== "never" && parseOpenAt(raw) === null ? raw : null;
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
