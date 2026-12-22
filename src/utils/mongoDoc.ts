// mongodb driver v6 的 findOneAndUpdate / findOneAndDelete 直接回文件，v5 以前包在
// { value } 裡。專案各處都寫成 `res?.value || res` 來同時吃兩種，型別上那是
// 「在 WithId<T> 上讀 .value」會報錯，所以每個呼叫點都得 cast 一次。
//
// 這支把那段 cast 收成一份：`const doc = resultDoc(res)`。

/** 取出 findOneAndUpdate / findOneAndDelete 的文件，新舊 driver 的回傳形狀都吃。 */
export function resultDoc<T>(res: T | { value?: T | null } | null | undefined): T | null {
  if (!res) return null;
  const wrapped = (res as { value?: T | null }).value;
  return wrapped ?? (res as T);
}
