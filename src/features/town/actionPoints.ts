// 行動力的純計算。不碰 DB、不讀身分組，方便測試。

export interface ApState {
  ap: number;
  ap_updated_at: number;
  ap_bonus_date: string | null;
  ap_bonus_granted: number;
}

export interface ApContext {
  now: number;
  /** yyyy-MM-dd（遊戲時區） */
  today: string;
  regenMs: number;
  /** 含所有加成後的上限 */
  cap: number;
  /** 今天應發的額外行動力 */
  bonus: number;
}

export type ResolvedAp = ApState & { nextRegenAt: number | null; fullAt: number | null };

// 先補自然回復，再補今天還沒發的額外行動力。
// 超過上限的部分（例如訂閱到期後上限變低）保留不沒收，只是不再回復。
export function resolveAp(stored: ApState, ctx: ApContext): ResolvedAp {
  const { now, today, regenMs, cap, bonus } = ctx;
  let ap = stored.ap;
  let updatedAt = stored.ap_updated_at;

  if (ap < cap) {
    const ticks = Math.max(0, Math.floor((now - updatedAt) / regenMs));
    ap = Math.min(cap, ap + ticks);
    updatedAt += ticks * regenMs;
  }

  let date = stored.ap_bonus_date;
  let granted = date === today ? stored.ap_bonus_granted : 0;
  // 只記實際補進去的量，滿的時候沒領到的部分之後有空位再補
  if (bonus > granted && ap < cap) {
    const added = Math.min(cap - ap, bonus - granted);
    ap += added;
    granted += added;
    date = today;
  }

  // 滿了就停錶，之後花掉才從花的那一刻重新起算。
  if (ap >= cap) updatedAt = now;

  return {
    ap,
    ap_updated_at: updatedAt,
    ap_bonus_date: date,
    ap_bonus_granted: granted,
    nextRegenAt: ap < cap ? updatedAt + regenMs : null,
    fullAt: ap < cap ? updatedAt + (cap - ap) * regenMs : null,
  };
}
