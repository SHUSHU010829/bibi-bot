/**
 * Counters：各功能自己用 string key 當 `_id` 的小型狀態表
 * （置頂看板的訊息 id、公會贓物基金、遊戲房流水號…）。
 * 每個功能存的欄位不同，所以除了 `_id` 之外都用 index signature。
 */
export interface CounterDoc {
  _id: string;
  [field: string]: unknown;
}
