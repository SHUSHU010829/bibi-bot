export function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/** 擲三顆骰，回傳由小到大排序的點數 */
export function rollThree(): number[] {
  return [randInt(1, 6), randInt(1, 6), randInt(1, 6)].sort((a, b) => a - b);
}
