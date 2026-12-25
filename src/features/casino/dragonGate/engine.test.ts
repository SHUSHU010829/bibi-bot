import { test } from "node:test";
import assert from "node:assert/strict";
import { calcMultiplier, classifyDeck } from "./engine";
import { freshShuffledDeck, rankOf, type Card } from "../blackjack/deck";

const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K"];

function gate(low: string, high: string): { lowCard: Card; highCard: Card; deck: Card[] } {
  const deck = freshShuffledDeck(2);
  const take = (rank: string) => deck.splice(deck.findIndex((c) => rankOf(c) === rank), 1)[0];
  return { lowCard: take(low), highCard: take(high), deck };
}

// 每一種柱距的莊家優勢都要一致
test("射龍門：每種柱距的賠率都符合設定的莊家優勢", () => {
  for (let lo = 0; lo < RANKS.length; lo += 1) {
    for (let hi = lo + 2; hi < RANKS.length; hi += 1) {
      if (lo === 0 && hi === RANKS.length - 1) continue;
      const { lowCard, highCard, deck } = gate(RANKS[lo], RANKS[hi]);
      const m = calcMultiplier(lowCard, highCard, deck, 0.05);
      const { between, outside, hit, total } = classifyDeck(lowCard, highCard, deck);
      const ev = (between * m - outside - 2 * hit) / total;
      assert.ok(m > 0, `${RANKS[lo]}-${RANKS[hi]} 沒有賠率`);
      assert.ok(ev <= -0.05 + 1e-9 && ev > -0.07, `${RANKS[lo]}-${RANKS[hi]} 期望值 ${ev}`);
    }
  }
});
