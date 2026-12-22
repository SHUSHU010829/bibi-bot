// 21 點牌堆：1 副 52 張，每局 freshShuffledDeck() 重新洗。
// 牌的編碼：2 字元字串
//   rank: A 2 3 4 5 6 7 8 9 T J Q K
//   suit: S H D C  (♠♥♦♣)
//   例如 "AS" = A♠、"TD" = 10♦、"KH" = K♥

export const SUITS = ["S", "H", "D", "C"] as const;
export const RANKS = [
  "A", "2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K",
] as const;

export type Suit = (typeof SUITS)[number];
export type Rank = (typeof RANKS)[number];
/** 牌面編碼：rank + suit 的 2 字元字串，如 "AS" */
export type Card = string;

function buildDeck(count = 1): Card[] {
  const decks = Math.max(1, Math.floor(count));
  const deck: Card[] = [];
  for (let n = 0; n < decks; n += 1) {
    for (const r of RANKS) {
      for (const s of SUITS) {
        deck.push(`${r}${s}`);
      }
    }
  }
  return deck;
}

// Fisher–Yates 洗牌（in-place）。
function shuffleInPlace(deck: Card[]): Card[] {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function freshShuffledDeck(count = 1): Card[] {
  return shuffleInPlace(buildDeck(count));
}

// 從 deck 抽一張：不 mutate 原 array，回傳剩餘 deck（給 immutable state）。
export function drawOne(deck: Card[]): { card: Card; deck: Card[] } {
  if (!deck || deck.length === 0) {
    throw new Error("blackjack: deck is empty");
  }
  return { card: deck[0], deck: deck.slice(1) };
}

export function rankOf(card: Card): string {
  return card[0];
}

export function suitOf(card: Card): string {
  return card[1];
}
