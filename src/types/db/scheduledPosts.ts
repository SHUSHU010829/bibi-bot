/** ScheduledPosts：發過的定時公告。_id 是 config 裡的公告 id。 */
export interface ScheduledPostDoc {
  _id: string;
  claimedAt: Date;
  sentAt?: Date;
  messageId?: string;
}
