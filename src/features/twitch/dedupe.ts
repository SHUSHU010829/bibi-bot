import "colors";
import type { Collection } from "mongodb";

import type { TwitchLiveStateDoc } from "../../types/db";

type States = Collection<TwitchLiveStateDoc> | null | undefined;

// _id = 使用者 login (小寫)，存上一次已通知的 streamId。
// 同一個 streamId 只會通知一次；下播後再開新一場 (新 streamId) 才會再通知。

export const ensureIndexes = async (collection: States) => {
  if (!collection) return;
  // 預留：未來想做 TTL 清掉長期下線的紀錄就在這裡加
};

export const getLastStreamId = async (collection: States, login: string) => {
  if (!collection) return null;
  const doc = await collection.findOne({ _id: login.toLowerCase() });
  return doc?.lastStreamId || null;
};

export const setLastStreamId = async (
  collection: States,
  login: string,
  streamId: string,
  extra: Partial<TwitchLiveStateDoc> = {},
) => {
  if (!collection) return;
  await collection.updateOne(
    { _id: login.toLowerCase() },
    {
      $set: {
        lastStreamId: streamId,
        notifiedAt: new Date(),
        ...extra,
      },
    },
    { upsert: true },
  );
};
