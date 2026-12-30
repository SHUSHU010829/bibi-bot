// 打工 / 挖礦「到點通知」訂閱服務。
//
// 玩家在 /打工、/挖礦 結果訊息下方的按鈕可開關通知。開啟後一旦該活動的冷卻
// 結束，cron 掃描器（events/ready/cooldownReminderScheduler.js）會 DM 提醒玩家。
//
// 資料存於 CooldownReminders：{ userId, guildId, type, enabled, readyAt, notified }
// 以 (userId, guildId, type) 唯一。readyAt 為冷卻結束的 epoch ms；notified 防重複 DM。

import "colors";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} from "discord.js";

import { casino } from "../../config";
import * as notifyPrefs from "./notifyPrefs";
import type { Client } from "discord.js";
import type { WithId } from "mongodb";
import type { CooldownReminderDoc } from "../../types/db";
import { isTownLive } from "../town/access";
import { commandChannelLinkId, isHomeGuild } from "../../features/guildSettings/service";

export const CUSTOM_ID_PREFIX = "cdnotify";

/** TYPE_META 的 key；同時是 customId 的中段與 DB 的 type 欄位 */
export type ReminderType =
  | "work"
  | "mining"
  | "fish"
  | "crash"
  | "dungeon"
  | "farm";

interface ReminderTypeMeta {
  label: string;
  emoji: string;
  command: string;
  channelKey: string;
  /** 活動有專屬頻道時直接指定，優先於 channelKey */
  channelId?: string;
  notifyText?: string;
  triggerWord?: string;
}

// 各活動的呈現與 DM 文案。type 同時用於 customId 與 DB 欄位。
// notifyText：若有指定，scanAndNotify 會用它取代預設「冷卻結束囉」的文案；
// 用於語意不是「冷卻結束」的提醒（例如地下城體力補滿）。
// triggerWord：/通知設定 開啟時面板回覆會用「目前/下次{triggerWord}時會私訊提醒你」，
// 未指定時預設為「冷卻結束」。
// channelKey：對應 server.json commandChannels 的分類，DM 用來附上前往該頻道的連結。
// channelId：直接指定連結頻道，優先於 channelKey（用於活動有專屬頻道的情況）。
export const TYPE_META: Record<ReminderType, ReminderTypeMeta> = {
  work: { label: "打工", emoji: "💼", command: "/打工", channelKey: "mining" },
  mining: { label: "挖礦", emoji: "⛏️", command: "/挖礦", channelKey: "mining" },
  fish: { label: "釣魚", emoji: "🎣", command: "/釣魚", channelKey: "fishing" },
  crash: {
    label: "火箭",
    emoji: "🚀",
    command: "/賭場 火箭",
    channelKey: "casino",
    channelId: casino?.crash?.notifyChannelId,
  },
  dungeon: {
    label: "地下城",
    emoji: "🔋",
    command: "/地下城",
    notifyText: "體力已補滿，快來大顯身手！",
    triggerWord: "體力補滿",
    channelKey: "boss",
  },
  farm: {
    label: "農場",
    emoji: "🌾",
    command: "/農場 查看",
    notifyText: "作物成熟了，快來收成！",
    triggerWord: "作物成熟",
    channelKey: "farm",
  },
};

// 依活動分類取出該頻道的 Discord 深連結，找不到時退回一般頻道。
function channelLink(guildId: string, meta: ReminderTypeMeta) {
  const channelId =
    (isHomeGuild(guildId) && meta.channelId) ||
    commandChannelLinkId(guildId, meta.channelKey);
  if (!channelId) return null;
  return `https://discord.com/channels/${guildId}/${channelId}`;
}

interface ReminderKey {
  userId: string;
  guildId: string;
  type: ReminderType;
}

function coll(client: Client) {
  return client.cooldownRemindersCollection || null;
}

export function buildCustomId(type: ReminderType, ownerId: string) {
  return `${CUSTOM_ID_PREFIX}_${type}_${ownerId}`;
}

// 解析 cdnotify_<type>_<ownerId>。ownerId 為純數字 Discord ID，不含底線。
export const isReminderType = (v: string): v is ReminderType =>
  Object.prototype.hasOwnProperty.call(TYPE_META, v);

export function parseCustomId(customId: string) {
  if (typeof customId !== "string") return null;
  if (!customId.startsWith(`${CUSTOM_ID_PREFIX}_`)) return null;
  const rest = customId.slice(CUSTOM_ID_PREFIX.length + 1);
  const idx = rest.indexOf("_");
  if (idx < 0) return null;
  const type = rest.slice(0, idx);
  const ownerId = rest.slice(idx + 1);
  if (!isReminderType(type) || !ownerId) return null;
  return { type, ownerId };
}

// 產生通知開關按鈕。enabled 決定外觀（開＝綠燈鈴鐺，關＝灰色靜音）。
export function buildButtonRow({
  type,
  ownerId,
  enabled,
}: {
  type: ReminderType;
  ownerId: string;
  enabled?: boolean;
}) {
  const button = new ButtonBuilder()
    .setCustomId(buildCustomId(type, ownerId))
    .setLabel(enabled ? "到點通知：開" : "到點通知：關")
    .setEmoji(enabled ? "🔔" : "🔕")
    .setStyle(enabled ? ButtonStyle.Success : ButtonStyle.Secondary);
  return new ActionRowBuilder<ButtonBuilder>().addComponents(button);
}

export async function getState(
  client: Client,
  { userId, guildId, type }: ReminderKey,
) {
  const c = coll(client);
  if (!c) return null;
  return c.findOne({ userId, guildId, type }).catch(() => null);
}

// 透過 guild 反查 member，才能把 Twitch 訂閱的體力上限加乘算進 staminaMax。
// cache 沒有就 fetch；任何失敗都回 null（當作沒有加乘，不報錯）。
async function fetchGuildMember(client: Client, guildId: string, userId: string) {
  try {
    const guild = client.guilds?.cache?.get(guildId);
    if (!guild) return null;
    return (
      guild.members.cache.get(userId) ||
      (await guild.members.fetch(userId).catch(() => null))
    );
  } catch (_) {
    return null;
  }
}

// 讀取目前冷卻結束時間（epoch ms）。沒有資料或已結束回 0。
export async function currentCooldownAt(
  client: Client,
  { userId, guildId, type }: ReminderKey,
) {
  if (type === "work") {
    const p = await client.workProfilesCollection
      ?.findOne({ userId, guildId })
      .catch(() => null);
    return p?.work_cooldown_at || 0;
  }
  if (type === "dungeon") {
    // 地下城體力滿的預估時間：拿目前 stamina + 回復速率推算到上限為止。
    const dungeonService = require("../mining/dungeonService") as typeof import("../mining/dungeonService");
    const member = await fetchGuildMember(client, guildId, userId);
    return dungeonService.staminaFullAt(client, { userId, guildId, member });
  }
  if (type === "crash") {
    // 火箭沒有冷卻 profile，改由「上一局結算時間 + 補燃料冷卻」推算下次可發射時間。
    const cooldownSec = casino?.crash?.cooldownSeconds ?? 0;
    if (cooldownSec <= 0) return 0;
    const lastSettled = await client.crashGamesCollection
      ?.findOne(
        { userId, guildId, status: "settled" },
        { sort: { updatedAt: -1 }, projection: { updatedAt: 1 } }
      )
      .catch(() => null);
    if (!lastSettled?.updatedAt) return 0;
    const readyAt = +lastSettled.updatedAt + cooldownSec * 1000;
    return readyAt > Date.now() ? readyAt : 0;
  }
  if (type === "farm") {
    // 最早成熟的「成長中」地塊；沒有就回 0。
    const plot = await client.farmPlotsCollection
      ?.findOne(
        { userId, guildId, status: "growing" },
        { sort: { ready_at: 1 }, projection: { ready_at: 1 } },
      )
      .catch(() => null);
    return plot?.ready_at || 0;
  }
  const p = await client.miningProfilesCollection
    ?.findOne({ userId, guildId })
    .catch(() => null);
  if (type === "fish") return p?.fish_cooldown_at || 0;
  return p?.mine_cooldown_at || 0;
}

// 切換開/關。開啟時記錄本次冷卻結束時間並重置 notified；若冷卻已結束則直接標記
// notified（無需提醒）。回傳新的 enabled 狀態。
export async function toggle(
  client: Client,
  { userId, guildId, type, readyAt }: ReminderKey & { readyAt?: number },
) {
  const c = coll(client);
  if (!c) return { ok: false };

  const existing = await c.findOne({ userId, guildId, type }).catch(() => null);
  const nextEnabled = !existing?.enabled;
  const ready = readyAt || 0;

  await c
    .updateOne(
      { userId, guildId, type },
      {
        $set: {
          enabled: nextEnabled,
          readyAt: nextEnabled ? ready : existing?.readyAt || 0,
          // 開啟但冷卻已過 → 無需提醒；開啟且還在冷卻 → 等掃描器觸發
          notified: nextEnabled ? ready <= Date.now() : true,
          updatedAt: new Date(),
        },
        $setOnInsert: { userId, guildId, type, createdAt: new Date() },
      },
      { upsert: true }
    )
    .catch(() => {});

  return { ok: true, enabled: nextEnabled };
}

// 只有「已開啟通知」的訂閱才更新到最新冷卻並重置 notified；沒訂閱不主動建立。
// 供 /打工、/挖礦 成功後呼叫，讓通知持續追蹤最近一次的冷卻。
// 若 readyAt 已過（例如用 CD 縮短券把冷卻直接歸零），代表玩家當下就能挖、人也在現場，
// 直接標記 notified 避免掃描器補送多餘的「冷卻結束」DM。
//
// 例外：farm 是唯一「同一訂閱可連續觸發多次 DM」的型別（一塊地一塊地成熟）。
// 若目前已有「到點但尚未發 DM」的 pending 通知（notified=false 且 readyAt<=now），
// 不要被新動作的 readyAt 蓋掉——讓 cron 先把那筆 DM 發完，之後會由 advanceAfterNotify
// 自動推進到下一塊；否則會把還沒發出的提醒整個吃掉（例如成熟前一秒種了新地塊）。
//
// 其它類型（mining/work/fish/dungeon/crash）一個訂閱只追一個下次冷卻、不會 advance：
// 套用同樣的保留邏輯會吃掉下一輪通知——cron 把舊 pending claim 成 notified=true 後
// readyAt 還停在舊值，新的下次冷卻就永遠不會被掃到（玩家會「沒通知到」）。所以這些
// 類型一律直接覆蓋成最新冷卻；舊的「冷卻結束」DM 對剛動作完的玩家本來就沒意義。
export async function refreshIfEnabled(
  client: Client,
  { userId, guildId, type, readyAt }: ReminderKey & { readyAt?: number },
) {
  const c = coll(client);
  if (!c) return;
  const now = Date.now();

  if (type === "farm") {
    const existing = await c
      .findOne({ userId, guildId, type, enabled: true })
      .catch(() => null);
    if (
      existing &&
      !existing.notified &&
      existing.readyAt > 0 &&
      existing.readyAt <= now
    ) {
      return;
    }
  }

  await c
    .updateOne(
      { userId, guildId, type, enabled: true },
      {
        $set: {
          readyAt,
          notified: (readyAt || 0) <= now,
          updatedAt: new Date(),
        },
      }
    )
    .catch(() => {});
}

// 地下城體力上限是動態的（世界事件如「聖光降臨」、公會等級、Twitch 訂閱都會加乘），
// 存下的 readyAt 只是動作當下的快照。若快照存下後上限被拉高，實際還沒補滿——送 DM 前
// 即時重算一次，還沒滿就把 readyAt 順延到真正的補滿時間並把 notified 退回 false，
// 讓 cron 之後正確時間再觸發，不要在尚未補滿時就通知。回傳 true 代表「還沒滿、已順延」。
async function rescheduleDungeonIfNotFull(
  client: Client,
  r: WithId<CooldownReminderDoc>,
) {
  const c = coll(client);
  if (!c) return false;
  const dungeonService = require("../mining/dungeonService") as typeof import("../mining/dungeonService");
  const member = await fetchGuildMember(client, r.guildId, r.userId);
  const fullAt = await dungeonService
    .staminaFullAt(client, {
      userId: r.userId,
      guildId: r.guildId,
      member,
    })
    .catch(() => 0);
  if (fullAt > Date.now()) {
    await c
      .updateOne(
        { _id: r._id },
        { $set: { readyAt: fullAt, notified: false, updatedAt: new Date() } },
      )
      .catch(() => {});
    return true;
  }
  return false;
}

// scanAndNotify 在發完 DM 後呼叫，把 reminder 推進到「下一塊未來才會成熟」的 ready_at。
// 沒有下一塊則保持 notified=true（讓 reminder 靜下來，直到玩家下次動作觸發 refresh）。
// 目前只有 farm 是「同一個訂閱可能要連續觸發多次 DM」的型別，其它型別不需要推進。
async function advanceAfterNotify(
  client: Client,
  { userId, guildId, type }: ReminderKey,
) {
  if (type !== "farm") return;
  const c = coll(client);
  if (!c) return;
  const nextPlot = await client.farmPlotsCollection
    ?.findOne(
      { userId, guildId, status: "growing", ready_at: { $gt: Date.now() } },
      { sort: { ready_at: 1 }, projection: { ready_at: 1 } },
    )
    .catch(() => null);
  const nextReadyAt = nextPlot?.ready_at || 0;
  if (!nextReadyAt) return;
  await c
    .updateOne(
      { userId, guildId, type, enabled: true },
      {
        $set: {
          readyAt: nextReadyAt,
          notified: false,
          updatedAt: new Date(),
        },
      },
    )
    .catch(() => {});
}

// 掃描所有到點且尚未通知的訂閱，DM 提醒。先原子標記 notified 再 DM，避免重複洗版。
export async function scanAndNotify(client: Client) {
  // 開放逼逼鎮後沒有冷卻可以提醒了
  if (isTownLive()) return;
  const c = coll(client);
  if (!c) return;

  const now = Date.now();
  const due = await c
    .find({ enabled: true, notified: false, readyAt: { $gt: 0, $lte: now } })
    .limit(200)
    .toArray()
    .catch(() => []);

  for (const r of due) {
    const claim = await c
      .updateOne(
        { _id: r._id, notified: false },
        { $set: { notified: true, updatedAt: new Date() } }
      )
      .catch(() => ({ modifiedCount: 0 }));
    if (!claim.modifiedCount) continue;

    // 地下城：claim 後、送 DM 前，用當前狀態重新核對是否真的補滿。若上限被拉高導致
    // 還沒滿，rescheduleDungeonIfNotFull 會順延 readyAt 並把 notified 退回 false，
    // 這次就跳過不通知（避免在尚未補滿時提早 DM）。
    if (r.type === "dungeon") {
      const notFull = await rescheduleDungeonIfNotFull(client, r);
      if (notFull) continue;
    }

    // 不管 DM 是否真的送出（主開關關、user fetch 失敗、DM 被擋…），claim 過後一定要
    // 推進 farm reminder 到下一塊，否則後面成熟的地塊也會被一起卡住。
    try {
      const meta = isReminderType(r.type) ? TYPE_META[r.type] : null;
      if (!meta) continue;

      const masterOn = await notifyPrefs.isMasterEnabled(
        client,
        r.userId,
        r.guildId
      );
      if (!masterOn) continue;

      const user = await client.users.fetch(r.userId).catch(() => null);
      if (!user) continue;

      const guildName = client.guilds.cache.get(r.guildId)?.name || "伺服器";
      const desc = meta.notifyText
        ? `你在 **${guildName}** 的${meta.label}${meta.notifyText}`
        : `你在 **${guildName}** 的${meta.label}冷卻結束囉，快來大顯身手！`;

      const embed = new EmbedBuilder()
        .setColor(0x57f287)
        .setTitle(`${meta.emoji} ${meta.label}提醒`)
        .setDescription(desc);

      const components: ActionRowBuilder<ButtonBuilder>[] = [];
      const link = channelLink(r.guildId, meta);
      if (link) {
        components.push(
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setStyle(ButtonStyle.Link)
              .setLabel(`前往頻道使用 ${meta.command}`)
              .setURL(link)
          )
        );
      }
      await user.send({ embeds: [embed], components }).catch(() => {});
    } finally {
      if (isReminderType(r.type)) {
        await advanceAfterNotify(client, {
          userId: r.userId,
          guildId: r.guildId,
          type: r.type,
        });
      }
    }
  }
}
