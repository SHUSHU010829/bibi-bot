// 寫入端的欄位名安全網。
//
// 為什麼需要這個：mongodb 的 Filter<T> / UpdateFilter<T> 為了支援 dot-notation
// 而帶 index signature，所以 `$set: { conut: 1 }` 這種欄位名打錯「不會」被擋下來
// —— 連官方的 StrictUpdateFilter 也不會（它的 StrictMatchKeysAndValues 定義結尾是
// `& Document`，逃生門沒關）。實測結論見 docs/TYPESCRIPT_MIGRATION_PLAN.md §6.1。
//
// 用法（轉成 .ts 的 service 一律這樣寫）：
//   await client.miningProfilesCollection.updateOne(
//     { userId, guildId },
//     { $set: fields<MiningProfile>({ batch_pass_expires_at: expiresAt }) },
//   );
//
// 打錯欄位名（含巢狀路徑 "backpack.stoen"）或值型別不符都會編譯失敗，
// 而合法的 dot-notation（"backpack.stone"）照常支援。

import type { Join, MatchKeysAndValues, NestedPaths } from "mongodb";

/** T 的所有合法欄位路徑，含 dot-notation 巢狀路徑 */
export type DocPath<T> = Join<NestedPaths<T, []>, ".">;

type PathValue<T, K> = K extends keyof T ? T[K] : unknown;

/** 只允許 schema 真的有的 key，沒有 index signature 逃生門 */
export type Fields<T> = { [K in DocPath<T>]?: PathValue<T, K> };

/** 把檢查過的欄位物件交給 $set / $setOnInsert / $min / $max */
export function fields<T>(update: Fields<T>): MatchKeysAndValues<T> {
  return update as MatchKeysAndValues<T>;
}
