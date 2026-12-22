// 魚蝦蟹（Fish-Prawn-Crab / Hoo Hey How）純結算引擎。
// 三顆骰子，每面是六種符號之一。玩家押其中一種符號，
// 依三顆骰中該符號出現次數派彩：
//   0 → 沒中；1 → 1:1（拿回 2 倍）；2 → 2:1（拿回 3 倍）；3 → 3:1（拿回 4 倍）。
// 與骰寶的「單骰」同樣的數學。

// 六種符號（key 為系統內部代號，name 為玩家可見中文，emoji 搭配顯示）
/** 六種符號；key 為系統內部代號，name 為玩家可見中文 */
export interface FpcSymbol {
  key: string;
  name: string;
  emoji: string;
}

export const SYMBOLS: FpcSymbol[] = [
  { key: "fish", name: "魚", emoji: "🐟" },
  { key: "prawn", name: "蝦", emoji: "🦐" },
  { key: "crab", name: "蟹", emoji: "🦀" },
  { key: "gourd", name: "葫蘆", emoji: "🫛" },
  { key: "coin", name: "金錢", emoji: "🪙" },
  { key: "rooster", name: "雞", emoji: "🐓" },
];

export const SYMBOL_BY_KEY = SYMBOLS.reduce<Record<string, FpcSymbol>>((m, s) => {
  m[s.key] = s;
  return m;
}, {});

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// 擲三顆骰，回傳三個符號 key 陣列。
export function rollThree(): string[] {
  return [0, 0, 0].map(() => SYMBOLS[randInt(0, SYMBOLS.length - 1)].key);
}

export function symbolLabel(key: string): string {
  const s = SYMBOL_BY_KEY[key];
  return s ? `${s.emoji} ${s.name}` : key;
}

export interface FpcBet {
  symbol: string;
  amount: number;
}

/** payout 含本金，輸 = 0；multiplier = 骰出的次數 */
export interface FpcBetSettlement {
  won: boolean;
  payout: number;
  multiplier: number;
  count: number;
}

// 結算單一注。
// 回傳 { won, payout, multiplier, count }
//   payout 是拿回的總額（含本金），輸 = 0
//   multiplier 是純獎金倍率（= count），輸時為 0
export function settleBet(
  bet: FpcBet,
  roll: string[]
): FpcBetSettlement {
  const count = roll.filter((r) => r === bet.symbol).length;
  if (count === 0) return { won: false, payout: 0, multiplier: 0, count: 0 };
  return {
    won: true,
    payout: bet.amount * (1 + count),
    multiplier: count,
    count,
  };
}

export function settleRound(bets: FpcBet[], roll: string[]) {
  const results = bets.map((bet) => ({
    bet,
    ...settleBet(bet, roll),
  }));
  const totalBet = bets.reduce((s, b) => s + b.amount, 0);
  const totalPayout = results.reduce((s, r) => s + r.payout, 0);
  return { roll, totalBet, totalPayout, results };
}

