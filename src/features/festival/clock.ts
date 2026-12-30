import { DateTime } from "luxon";
import { festival } from "../../config";

// 試玩用：把活動的「現在」往前撥。只存在記憶體，重啟就恢復真實時間。
let offsetMs = 0;

/** 忘記撥回也沒關係：真實時間一進檔期，位移就作廢 */
export function isSimulated(): boolean {
  if (offsetMs !== 0 && isLivePeriod()) offsetMs = 0;
  return offsetMs !== 0;
}
export const now = () => Date.now() + (isSimulated() ? offsetMs : 0);

export function parseLocal(iso: string): number {
  return DateTime.fromISO(iso, { zone: festival.timezone }).toMillis();
}

/** 結束太久就不再補結算：去重紀錄會過期，久了再跑會重複發獎 */
const SETTLE_GRACE_MS = 3 * 86_400_000;

/** 真實時間落在春節檔期內（含結束後補結算的幾天）：這時不准撥時鐘，免得全服被切到測試資料 */
export function isLivePeriod(realNow = Date.now()): boolean {
  return realNow >= parseLocal(festival.nian.openAt) && realNow < parseLocal(festival.lantern.endAt) + SETTLE_GRACE_MS;
}

export function simulateAt(targetMs: number): void {
  offsetMs = targetMs - Date.now();
}

export function resetClock(): void {
  offsetMs = 0;
}

export const isPastGrace = (endMs: number) => now() > endMs + SETTLE_GRACE_MS;

const TEST_SUFFIX = "_test";
/** 試玩資料另存一份檔期，正式開始時才不會混進測試紀錄 */
export const seasonId = (base: string) => (isSimulated() ? `${base}${TEST_SUFFIX}` : base);
export const isTestSeason = (season: string) => season.endsWith(TEST_SUFFIX);
