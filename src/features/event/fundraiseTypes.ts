import type { WithId } from "mongodb";
import type { EventItemPoolEntry, HostedEventDoc, HostedEventFunding } from "../../types/db";

// service 與 view 共用的型別都放這裡，不要讓 view 去 import service
// —— 那會把「service → view（組卡片）」的單向相依變成循環。

/** 募資活動的文件一定帶 funding；一般 /活動 建立的活動沒有。 */
export type FundraiseDoc = HostedEventDoc & { funding: HostedEventFunding };
export type FundraiseEventDoc = WithId<HostedEventDoc> & { funding: HostedEventFunding };

/** 同一位贊助者的所有贊助加總（金幣一筆、物品依 value 併）。 */
export interface DonorSummary {
  userId: string;
  username: string;
  coins: number;
  items: EventItemPoolEntry[];
}
