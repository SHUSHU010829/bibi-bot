import type { ObjectId } from "mongodb";

/** Google 地圖連結抓回來的店家資訊。 */
/** services/mapMetaFetcher 抓回來的 Google Maps metadata，原樣存進文件。 */
export interface RecommendationMapMeta {
  sourceUrl: string;
  finalUrl: string;
  placeName: string | null;
  address: string | null;
  description: string | null;
  image: string | null;
  lat: number | null;
  lng: number | null;
  fetchedAt: Date;
}

/** Recommendations：一則推薦訊息一筆，messageId 唯一。分類由 AI 產生、玩家可再編輯。 */
export interface RecommendationDoc {
  _id?: ObjectId;
  messageId: string;
  channelId: string;
  guildId: string;
  authorId: string;
  authorName: string;
  authorTag: string;
  content: string;
  cleanText: string;
  mapUrls: string[];
  mapMetas: RecommendationMapMeta[];
  attachments: string[];
  messageUrl: string;
  type: string;
  cuisine: string | null;
  mealTimes?: string[];
  area: string | null;
  name: string | null;
  summary: string | null;
  keywords?: string[];
  classifyConfirmed: boolean;
  classifyPromptId?: string;
  createdAt: Date;
  updatedAt: Date;
}
