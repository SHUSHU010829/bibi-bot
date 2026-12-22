// catch 變數在 `useUnknownInCatchVariables` 底下是 `unknown`。這三個 helper 做的事
// 跟以前直接寫 `err.message` / `err.stack` / `err.code` 完全一樣：拿得到就回值，
// 拿不到（丟出來的不是物件、或沒有那個欄位）就是 undefined。
//
// 刻意不做「是不是 Error 實例」的判斷 —— discord.js 的 DiscordAPIError、mongodb 的
// MongoServerError 都不是純 Error 形狀，判了反而會把真正要印的訊息吃掉。

const asRecord = (err: unknown): Record<string, unknown> =>
  err !== null && (typeof err === "object" || typeof err === "function")
    ? (err as Record<string, unknown>)
    : {};

export const errMessage = (err: unknown): string | undefined =>
  asRecord(err).message as string | undefined;

export const errStack = (err: unknown): string | undefined =>
  asRecord(err).stack as string | undefined;

/** discord.js 是數字（10062 / 40060），mongodb 與 node 是字串（11000 其實是數字，ENOENT 是字串）。 */
export const errCode = (err: unknown): string | number | undefined =>
  asRecord(err).code as string | number | undefined;
