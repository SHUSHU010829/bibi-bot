/**
 * 匿名匯出遊戲數值資料（唯讀），給新版架構校正數值與付費權益換算用。
 *
 * 在 VPS 的 repo 目錄執行（不必重建映像，腳本由 stdin 餵進 bot 容器）：
 *   docker exec -i bbbot node - < scripts/exportGameData.js > bibi-export.json
 *
 * 加 --no-discord 則不向 Discord 查詢訂閱／加成／贊助身分組：
 *   docker exec -i bbbot node - --no-discord < scripts/exportGameData.js > bibi-export.json
 *
 * 只做 find / aggregate / listCollections 與 Discord 的 GET，不寫入任何資料。
 * 匿名方式是白名單：只輸出數字、布林與程式內定義的代號，名稱、備註、交易編號一律不讀出；
 * Discord ID 換成隨機編號（P0001），對照表不落地。輸出前會再掃一次，發現疑似 ID 就中止。
 */

const path = require("path");
const crypto = require("crypto");
const { createRequire } = require("module");

// 由 stdin 執行時沒有腳本路徑，相依套件與 config 都從目前目錄（容器內是 /app）解析
const requireFromCwd = createRequire(path.join(process.cwd(), "package.json"));

const DB_NAME = "MorningBot";
const TZ = "Asia/Taipei";
const DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

// 這些欄位的字串是程式定義的代號（裝備、魚場、狀態…），其餘字串一律丟棄
const CODE_KEYS = new Set([
  "pickaxe", "weapon", "shield", "fishing_rod", "last_fish_location",
  "dungeon_auto_potion_tier", "dungeon_auto_stamina_tier", "quality",
  "type", "status", "recipeId", "symbol", "listingStatus", "marketSentiment",
  "date", "forDate",
]);
const DROP_KEYS = new Set([
  "_id", "userId", "user_id", "guildId", "guild_id", "username", "avatarHash",
  "chatBuffer", "name", "meta",
]);

const log = (msg) => process.stderr.write(`[export] ${msg}\n`);
const warnings = [];
function warn(msg) {
  warnings.push(msg);
  log(`警告：${msg}`);
}

function looksLikeId(text) {
  return /\d{15,}/.test(text);
}

function code(value) {
  if (typeof value !== "string") return null;
  return /^[A-Za-z0-9_:.-]{1,60}$/.test(value) && !looksLikeId(value) ? value : "other";
}

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
});
function day(value) {
  if (value === null || value === undefined) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : dayFormat.format(d);
}

/** 遞迴保留數字 / 布林 / 日期（到天）/ 白名單代號，其餘全部丟掉 */
function scrub(value, key) {
  if (value === null) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : null;
  }
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return CODE_KEYS.has(key) ? code(value) : undefined;
  if (value instanceof Date) return day(value);
  if (Array.isArray(value)) {
    return value.map((v) => scrub(v, key)).filter((v) => v !== undefined);
  }
  if (typeof value === "object") {
    if (value._bsontype) return undefined;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (DROP_KEYS.has(k) || !/^[A-Za-z0-9_:.-]{1,60}$/.test(k) || looksLikeId(k)) continue;
      const cleaned = scrub(v, k);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return undefined;
}

function createAnonymizer(prefix) {
  const codes = new Map();
  const get = (id) => {
    if (id === null || id === undefined || id === "") return null;
    const key = String(id);
    if (!codes.has(key)) codes.set(key, `${prefix}${String(codes.size + 1).padStart(4, "0")}`);
    return codes.get(key);
  };
  // 先打亂再編號，編號順序才不會透露加入先後
  get.seed = (ids) => {
    const list = [...new Set(ids.filter(Boolean).map(String))];
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = crypto.randomInt(i + 1);
      [list[i], list[j]] = [list[j], list[i]];
    }
    list.forEach(get);
  };
  get.ids = () => [...codes.keys()];
  return get;
}

function loadConfig(file) {
  for (const dir of ["src/config", "dist/config"]) {
    try {
      return requireFromCwd(path.resolve(dir, file));
    } catch {
      // 換下一個位置
    }
  }
  return null;
}

/** 訂閱 / 加成 / 贊助身分在 Discord 身分組上，DB 沒有，向 Discord 唯讀查詢 */
async function fetchRoles(guildId) {
  const token = process.env.BOT_TOKEN;
  if (!token || !guildId) {
    warn("缺少 BOT_TOKEN 或 GUILD_ID，略過身分組統計");
    return null;
  }
  const wanted = new Map();
  const tierRoles = loadConfig("level.json")?.twitchSync?.tierRoleIds || {};
  for (const [tier, id] of Object.entries(tierRoles)) if (id) wanted.set(id, `twitch_${tier}`);
  const booster = loadConfig("booster_perks.json")?.boosterPerks?.roleId;
  if (booster) wanted.set(booster, "booster");
  const donorRoles = loadConfig("donation.json")?.donation?.roleIds || {};
  if (donorRoles.donor) wanted.set(donorRoles.donor, "donor");
  if (donorRoles.vipDonor) wanted.set(donorRoles.vipDonor, "vip_donor");

  const holders = [];
  let totalMembers = 0;
  let after = "0";
  for (;;) {
    const res = await fetch(
      `https://discord.com/api/v10/guilds/${guildId}/members?limit=1000&after=${after}`,
      { headers: { Authorization: `Bot ${token}` } },
    );
    if (res.status === 429) {
      const body = await res.json().catch(() => ({}));
      await new Promise((r) => setTimeout(r, ((body.retry_after || 1) + 0.5) * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`Discord 回應 ${res.status}`);
    const members = await res.json();
    for (const m of members) {
      if (m.user?.bot) continue;
      totalMembers += 1;
      const roles = (m.roles || []).map((id) => wanted.get(id)).filter(Boolean);
      if (roles.length) holders.push({ id: m.user.id, roles });
    }
    if (members.length < 1000) break;
    after = members[members.length - 1].user.id;
  }
  return { totalMembers, holders };
}

async function main() {
  try {
    requireFromCwd("dotenv").config();
  } catch {
    // 容器內環境變數已由 compose 帶入
  }
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI 未設定");

  const { MongoClient } = requireFromCwd("mongodb");
  const client = new MongoClient(process.env.MONGO_URI);
  await client.connect();

  try {
    const db = client.db(DB_NAME);
    const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
    const rows = {};

    let guildId = process.env.GUILD_ID;
    if (!guildId) {
      const [top] = await db.collection("UserCoins").aggregate([
        { $group: { _id: "$guildId", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 1 },
      ]).toArray();
      guildId = top?._id;
      warn("GUILD_ID 未設定，改用玩家數最多的伺服器");
    }

    const find = async (name, filter, options) => {
      if (!existing.has(name)) {
        warn(`資料表 ${name} 不存在`);
        return [];
      }
      const docs = await db.collection(name).find(filter, options).toArray();
      rows[name] = docs.length;
      return docs;
    };
    const aggregate = async (name, pipeline) => {
      if (!existing.has(name)) {
        warn(`資料表 ${name} 不存在`);
        return [];
      }
      return db.collection(name).aggregate(pipeline, { allowDiskUse: true }).toArray();
    };
    const camel = { guildId };
    const snake = { guild_id: guildId };

    const now = new Date();
    const since = new Date(now.getTime() - DAYS * DAY_MS);

    log("讀取玩家資料…");
    const coins = await find("UserCoins", camel);
    const mining = await find("MiningProfiles", camel);
    const levels = await find("UserLevels", camel);
    const work = await find("WorkProfiles", camel);
    const donations = await find("DonationRecords", camel);
    const unmatched = await find("UnmatchedDonations", { resolved: { $ne: true } });
    const inventory = await find("UserInventory", camel);
    const credit = await find("CreditProfiles", camel);
    const coinDeposits = await find("CoinDeposits", { ...camel, status: "active" });
    const goldHoldings = await find("GoldHoldings", camel);
    const goldDeposits = await find("GoldDeposits", { ...camel, status: "active" });
    const savings = await find("SavingsAccounts", camel);
    const loans = await find("Loans", { ...camel, status: { $ne: "repaid" } });
    const portfolio = await find("UserPortfolio", camel);
    const shorts = await find("StockShorts", camel);
    const stockMarket = await find("StockMarket", camel);
    const farmPlots = await find("FarmPlots", camel);
    const clubs = await find("GuildsClub", { ...camel, disbanded_at: null });
    const clubMembers = await find("GuildClubMembers", camel);

    const player = createAnonymizer("P");
    player.seed([coins, mining, levels, donations, inventory].flatMap((docs) => docs.map((d) => d.userId)));
    const club = createAnonymizer("C");
    club.seed(clubs.map((c) => c.guild_club_id));

    const players = new Map();
    const entry = (userId) => {
      const p = player(userId);
      if (!players.has(p)) players.set(p, { p });
      return players.get(p);
    };
    const push = (userId, field, value) => {
      const e = entry(userId);
      (e[field] ||= []).push(value);
    };

    for (const d of coins) entry(d.userId).coins = scrub(d);
    for (const d of mining) {
      const { food_bag: foodBag, ...rest } = d;
      const profile = scrub(rest);
      const meals = {};
      for (const f of foodBag || []) meals[code(f.recipeId)] = (meals[code(f.recipeId)] || 0) + 1;
      profile.food_bag_by_recipe = meals;
      entry(d.userId).mining = profile;
    }
    for (const d of levels) {
      const { badges, displayBadges, gameTitles, gameTitleMeta, ...rest } = d;
      entry(d.userId).level = scrub(rest);
    }
    for (const d of work) entry(d.userId).work = scrub(d);
    for (const d of credit) entry(d.userId).credit = scrub(d);
    for (const d of goldHoldings) entry(d.userId).gold = scrub(d);
    for (const d of savings) entry(d.userId).savings = scrub(d);
    for (const d of coinDeposits) push(d.userId, "coinDeposits", scrub(d));
    for (const d of goldDeposits) push(d.userId, "goldDeposits", scrub(d));
    for (const d of loans) push(d.userId, "loans", scrub(d));
    for (const d of portfolio) if (d.shares > 0) push(d.userId, "stocks", scrub(d));
    for (const d of shorts) if (d.shares > 0) push(d.userId, "shorts", scrub(d));
    for (const d of farmPlots) if (d.crop) push(d.userId, "farm", { crop: code(d.crop), status: code(d.status) });
    for (const d of inventory) {
      push(d.userId, "inventory", {
        type: code(d.type),
        itemId: code(d.itemId),
        qty: typeof d.qty === "number" ? d.qty : 1,
        equipped: !!d.equipped,
        expired: !!d.expired,
        expiresAt: day(d.expiresAt),
        fromDonation: d.source === "donation",
      });
    }
    for (const d of clubMembers) {
      if (d.userId && clubs.some((c) => c.guild_club_id === d.guild_club_id)) {
        entry(d.userId).club = club(d.guild_club_id);
      }
    }

    const payments = donations.map((d) => ({
      p: player(d.userId),
      date: day(d.grantedAt),
      amountNtd: d.amountNtd,
      tierId: d.tierId ? code(d.tierId) : null,
      skuId: d.skuId ? code(d.skuId) : null,
      platform: d.platform ? code(d.platform) : null,
      manual: !!d.manualGrantBy,
      roleExpiresAt: day(d.roleExpiresAt),
      roleRemoved: !!d.roleRemoved,
    }));

    log(`統計近 ${DAYS} 天活動…`);
    const activity = new Map();
    const columns = ["p", "date", "mine", "fish", "dungeon", "work", "coinIn", "coinOut", "messages", "voiceMinutes", "checkin"];
    const bump = (userId, date, column, n) => {
      if (!userId || !date) return;
      const key = `${player(userId)}|${date}`;
      if (!activity.has(key)) activity.set(key, [player(userId), date, ...columns.slice(2).map(() => 0)]);
      activity.get(key)[columns.indexOf(column)] += n;
    };
    const tsDay = (field) => ({ $dateToString: { format: "%Y-%m-%d", date: field, timezone: TZ } });

    // MineLogs 一次挖礦一筆；帶 source 的是鑽石播報補寫（賭石 / 地下城），不算挖礦次數
    for (const r of await aggregate("MineLogs", [
      { $match: { ...snake, ts: { $gte: since }, source: { $exists: false } } },
      { $group: { _id: { u: "$user_id", d: tsDay("$ts") }, n: { $sum: 1 } } },
    ])) bump(r._id.u, r._id.d, "mine", r.n);
    for (const r of await aggregate("FishLogs", [
      { $match: { ...snake, ts: { $gte: since } } },
      { $group: { _id: { u: "$user_id", d: tsDay("$ts") }, n: { $sum: 1 } } },
    ])) bump(r._id.u, r._id.d, "fish", r.n);

    const dungeonTotals = new Map();
    for (const r of await aggregate("DungeonRuns", [
      { $match: { ...snake, ended_at: { $gte: since } } },
      { $group: { _id: { u: "$user_id", d: tsDay("$ended_at"), t: "$theme", f: "$floor", r: "$result" }, n: { $sum: 1 } } },
    ])) {
      bump(r._id.u, r._id.d, "dungeon", r.n);
      const row = [player(r._id.u), code(r._id.t), r._id.f, code(r._id.r)];
      const key = row.join("|");
      if (!dungeonTotals.has(key)) dungeonTotals.set(key, [...row, 0]);
      dungeonTotals.get(key)[4] += r.n;
    }

    const coinSources = new Map();
    for (const r of await aggregate("CoinTransactions", [
      { $match: { ...camel, createdAt: { $gte: since } } },
      {
        $group: {
          _id: { u: "$userId", d: tsDay("$createdAt"), s: "$source" },
          n: { $sum: 1 },
          in: { $sum: { $cond: [{ $gt: ["$amount", 0] }, "$amount", 0] } },
          out: { $sum: { $cond: [{ $lt: ["$amount", 0] }, { $multiply: ["$amount", -1] }, 0] } },
        },
      },
    ])) {
      bump(r._id.u, r._id.d, "coinIn", r.in);
      bump(r._id.u, r._id.d, "coinOut", r.out);
      if (r._id.s === "work") bump(r._id.u, r._id.d, "work", r.n);
      const key = `${player(r._id.u)}|${code(r._id.s)}`;
      if (!coinSources.has(key)) coinSources.set(key, [player(r._id.u), code(r._id.s), 0, 0, 0]);
      const row = coinSources.get(key);
      row[2] += r.n;
      row[3] += r.in;
      row[4] += r.out;
    }

    for (const r of await aggregate("MessageStats", [
      { $match: { ...camel, date: { $gte: day(since) } } },
      { $group: { _id: { u: "$userId", d: "$date" }, n: { $sum: "$messageCount" } } },
    ])) bump(r._id.u, r._id.d, "messages", r.n);
    for (const r of await aggregate("VoiceStats", [
      { $match: { ...camel, date: { $gte: day(since) } } },
      { $group: { _id: { u: "$userId", d: "$date" }, n: { $sum: "$durationMinutes" } } },
    ])) bump(r._id.u, r._id.d, "voiceMinutes", r.n);
    for (const d of await find("DailyCheckin", { ...camel, date: { $gte: day(since) } })) {
      bump(d.userId, d.date, "checkin", 1);
    }

    log("讀取伺服器層級資料…");
    const snapshots = await find("EconomySnapshots", camel, { sort: { takenAt: 1 } });
    const orePrices = await find("OreMarketPrices", {}, { sort: { date: -1 }, limit: DAYS });
    // 指令名稱由程式定義（中文），不是玩家輸入
    const commands = (await find("CommandStats", {})).map((c) => ({
      name: String(c.name).slice(0, 60), count: c.count || 0, lastUsed: day(c.lastUsedAt),
    }));

    let roles = null;
    if (process.argv.includes("--no-discord")) {
      warnings.push("依參數略過 Discord 身分組統計");
    } else {
      log("向 Discord 查詢訂閱／加成／贊助身分組…");
      try {
        const result = await fetchRoles(guildId);
        if (result) {
          roles = { totalMembers: result.totalMembers, counts: {} };
          for (const { id, roles: held } of result.holders) {
            entry(id).roles = held;
            for (const r of held) roles.counts[r] = (roles.counts[r] || 0) + 1;
          }
        }
      } catch (err) {
        warn(`身分組統計失敗：${err.message}`);
      }
    }

    const output = {
      meta: {
        version: 1,
        generatedAt: day(now),
        days: DAYS,
        since: day(since),
        timezone: TZ,
        documentCounts: rows,
        warnings,
      },
      players: [...players.values()].sort((a, b) => a.p.localeCompare(b.p)),
      payments,
      unmatchedPayments: {
        count: unmatched.length,
        totalNtd: unmatched.reduce((s, d) => s + (d.amountNtd || 0), 0),
      },
      roles,
      activity: { columns, rows: [...activity.values()] },
      coinSources: { columns: ["p", "source", "count", "in", "out"], rows: [...coinSources.values()] },
      dungeonRuns: { columns: ["p", "theme", "floor", "result", "count"], rows: [...dungeonTotals.values()] },
      clubs: clubs.map((c) => ({ club: club(c.guild_club_id), ...scrub(c) })),
      stockMarket: stockMarket.map((s) => scrub(s)),
      economySnapshots: snapshots.map((s) => scrub(s)),
      oreMarketPrices: orePrices.map((s) => scrub(s)),
      commandStats: commands,
    };

    const json = JSON.stringify(output);
    const leaked = [...player.ids(), ...club.ids(), guildId].filter((id) => id && String(id).length >= 10 && json.includes(String(id)));
    if (leaked.length > 0 || /(?<![\d.])\d{15,}/.test(json)) {
      throw new Error("輸出內容疑似含有 Discord ID 或內部 ID，已中止，沒有寫出任何資料");
    }

    await new Promise((resolve) => process.stdout.write(`${json}\n`, resolve));
    log(`完成：${players.size} 位玩家、${payments.length} 筆贊助、${activity.size} 筆單日活動，${(json.length / 1024 / 1024).toFixed(2)} MB`);
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  log(`失敗：${err.message}`);
  process.exitCode = 1;
});
