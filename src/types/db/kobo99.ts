/** Kobo99Weeks 裡的一本書（來源可能是 Kobo 網站或 Readmoo 的 inbox 訊息）。 */
export interface Kobo99Book {
  date: string;
  title: string;
  author?: string | null;
  publisher?: string | null;
  description?: string | null;
  cover?: string | null;
  twUrl?: string | null;
  hkUrl?: string | null;
  url?: string | null;
  month?: number;
  day?: number;
  weekday?: string;
}

/** 一期（週四～下週三）的推播紀錄，key 是 YYYY-MM-DD。 */
export interface Kobo99SentEntry {
  claimedAt?: Date;
  sentAt?: Date;
}

/** Kobo99Weeks：_id 是 `${weekYear}-w${weekNumber}`。 */
export interface Kobo99WeekDoc {
  _id: string;
  year?: number;
  week?: number;
  startDate?: string | null;
  endDate?: string | null;
  url?: string | null;
  books?: Kobo99Book[];
  sent?: Record<string, Kobo99SentEntry>;
  fetchedAt?: Date;
  expiresAt?: Date;
}
