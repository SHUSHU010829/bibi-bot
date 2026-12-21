// @ts-check
const countDays = (books) => new Set((books || []).map((b) => b.date)).size;

const getWeek = (collection, cycleId) => collection.findOne({ _id: cycleId });

const isComplete = (doc) => countDays(doc?.books) >= 7;

const saveWeek = async (collection, { cycle, url, books, keepDays }) => {
  const now = new Date();
  await collection.updateOne(
    { _id: cycle.id },
    {
      $set: {
        year: cycle.year,
        week: cycle.week,
        startDate: cycle.start.toISODate(),
        endDate: cycle.end.toISODate(),
        url,
        books,
        fetchedAt: now,
        expiresAt: new Date(now.getTime() + keepDays * 24 * 60 * 60 * 1000),
      },
      $setOnInsert: { sent: {} },
    },
    { upsert: true }
  );
};

// 把新收到的書併進這期：同一天同書名的覆蓋，其餘保留（書單可能分好幾則訊息送來）
const mergeBooks = async (collection, { cycle, url, books, keepDays }) => {
  const existing = await getWeek(collection, cycle.id);
  const key = (b) => `${b.date}|${b.title}`;
  const merged = new Map((existing?.books || []).map((b) => [key(b), b]));
  for (const b of books) merged.set(key(b), b);
  const all = [...merged.values()].sort((a, b) => a.date.localeCompare(b.date));
  await saveWeek(collection, { cycle, url: url || existing?.url || null, books: all, keepDays });
  return { total: all.length, days: countDays(all) };
};

// 先佔位再送，避免兩個排程 / 手動觸發同時跑造成重複推播
const claimSend = async (collection, cycleId, date) => {
  const res = await collection.updateOne(
    { _id: cycleId, [`sent.${date}`]: { $exists: false } },
    { $set: { [`sent.${date}`]: { claimedAt: new Date() } } }
  );
  return res.modifiedCount === 1;
};

const confirmSend = (collection, cycleId, date) =>
  collection.updateOne(
    { _id: cycleId },
    { $set: { [`sent.${date}.sentAt`]: new Date() } }
  );

const releaseSend = (collection, cycleId, date) =>
  collection.updateOne({ _id: cycleId }, { $unset: { [`sent.${date}`]: "" } });

module.exports = { getWeek, isComplete, saveWeek, mergeBooks, claimSend, confirmSend, releaseSend };
