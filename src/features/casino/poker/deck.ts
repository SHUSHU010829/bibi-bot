// 德州撲克牌堆。共用 21 點的牌面編碼：
//   rank: A 2 3 4 5 6 7 8 9 T J Q K
//   suit: S H D C
//   "AS" = A♠

export const SUITS = ["S", "H", "D", "C"] as const;
export const RANKS = [
  "A", "2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K",
] as const;

export type Suit = (typeof SUITS)[number];
export type Rank = (typeof RANKS)[number];
/** 牌面編碼：rank + suit 的 2 字元字串，如 "AS" */
export type Card = string;

export function buildDeck(): Card[] {
  const deck: Card[] = [];
  for (const r of RANKS) {
    for (const s of SUITS) {
      deck.push(`${r}${s}`);
    }
  }
  return deck;
}

function shuffleInPlace(deck: Card[]): Card[] {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function freshShuffledDeck(): Card[] {
  return shuffleInPlace(buildDeck());
}

export function rankOf(card: Card): string {
  return card[0];
}

export function suitOf(card: Card): string {
  return card[1];
}
