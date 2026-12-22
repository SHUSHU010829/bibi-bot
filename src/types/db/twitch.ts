/** TwitchLiveState：_id 是實況主 login（小寫），存上一次已通知的 streamId。 */
export interface TwitchLiveStateDoc {
  _id: string;
  lastStreamId?: string | null;
  notifiedAt?: Date;
  displayName?: string | null;
  title?: string | null;
  gameName?: string | null;
  startedAt?: Date | string | null;
}
