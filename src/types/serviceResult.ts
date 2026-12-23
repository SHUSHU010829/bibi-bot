// service 回傳的 { ok: false; reason: ... } 聯集在「錯誤訊息表」裡的用法。
//
// 那些 handler 幾乎都長這樣：一次把每個 reason 的字串都組好，再用
// `msgs[result.reason]` 取出對應那一條。於是每個分支獨有的欄位（cap / used /
// balance / have…）在型別上都讀不到——實際執行時只有對應的那一條會被用到。
// LooseResult 把這些欄位視為選填，讓訊息表維持原本的寫法，而 reason 仍然精確。

/** 聯集裡所有分支的鍵 */
type AllKeys<T> = T extends unknown ? keyof T : never;

/** 某個鍵在各分支的型別聯集（沒有這個鍵的分支略過） */
type ValueOfKey<T, K extends PropertyKey> = T extends unknown
  ? K extends keyof T
    ? T[K]
    : never
  : never;

/** 失敗分支獨有的欄位（不含 ok / reason），全部變成選填 */
export type FailExtras<T, F = Extract<T, { ok: false }>> = {
  [K in Exclude<AllKeys<F>, "ok" | "reason">]?: ValueOfKey<F, K>;
};

/** service 回傳 + 失敗分支的選填欄位 */
export type LooseResult<T> = T & FailExtras<T>;
