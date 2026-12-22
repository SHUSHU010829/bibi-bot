/** FreeGamesPushed：_id 是 dedupe.buildKey 組出來的 key，TTL 由 expiresAt 控制。 */
export interface FreeGamePushedDoc {
  _id: string;
  platform: string;
  giveawayId: string | null;
  appid: number | null;
  name: string | null;
  endTime: number | null;
  pushedAt: Date;
  expiresAt: Date;
}
