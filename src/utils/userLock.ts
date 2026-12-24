const tails = new Map<string, Promise<unknown>>();

/** 同一個 key 的工作排隊執行。額度類的「先查再寫」要包起來；bot 只有一個行程，記憶體就夠。 */
export function withUserLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const run = (tails.get(key) ?? Promise.resolve()).then(task);
  const tail: Promise<unknown> = run
    .catch(() => {})
    .then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
  tails.set(key, tail);
  return run;
}

/** 轉帳額度：/轉帳 和委託發單共用 */
export const quotaKey = (guildId: string, userId: string) => `quota:${guildId}:${userId}`;
