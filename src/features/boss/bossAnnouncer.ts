import "colors";
import { EmbedBuilder, MessageFlags } from "discord.js";
import type { APIEmbedField, Client, MessageCreateOptions, SendableChannels } from "discord.js";
import { boss } from "../../config";
import { buildSettlementContainer } from "./bossView";
import * as bossBoard from "./bossBoard";
import * as bossSkills from "./bossSkills";
import * as bossBars from "./bossBars";
import * as bossEngine from "./bossEngine";
import type { BossEventDoc, BossSpawnSource } from "../../types/db";
import type { BossSettlement } from "./bossTypes";

function pickFrom<T>(arr: T[] | undefined | null): T | null {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  return arr[Math.floor(Math.random() * arr.length)];
}

// isTextBased() 窄化後的聯集含 PartialGroupDMChannel（沒有 send），公告頻道一定是
// 一般文字頻道，所以照其他 view 的做法另存成 SendableChannels。
async function resolveChannel(client: Client, id: string | undefined | null): Promise<SendableChannels | null> {
  if (!id) return null;
  const ch = await client.channels.fetch(id).catch(() => null);
  return ch?.isTextBased?.() ? (ch as SendableChannels) : null;
}

type NoticeCfg = Partial<typeof boss.preNotice> & { enabled?: boolean };

function noticeCfg(): NoticeCfg {
  return boss?.preNotice || {};
}

function fillNotice(tpl: string, { spawnAt, minutes, contributorCount }: { spawnAt: number; minutes?: number; contributorCount?: number }): string {
  const sec = Math.floor(spawnAt / 1000);
  return tpl
    .replace(/\{time\}/g, `<t:${sec}:t>`)
    .replace(/\{relative\}/g, `<t:${sec}:R>`)
    .replace(/\{minutes\}/g, String(minutes ?? 0))
    .replace(/\{contributors\}/g, String(contributorCount ?? 0));
}

// 出沒預告專用頻道（跟戰鬥頻道分開，只放「幾點會出現」這種小通知）。
async function sendNotice(client: Client, content: string | null | undefined) {
  const nc = noticeCfg();
  if (!nc.enabled || !content) return;
  const ch = await resolveChannel(client, nc.channelId || boss?.announceChannelId);
  if (!ch) return;
  await ch.send({ content, allowedMentions: { parse: [] } }).catch(() => {});
}

// 能量集滿的當下：先講「魔王被喚醒了，幾點會來」，不然玩家只看到能量條歸零會以為壞掉。
export async function announceSummonReserved(client: Client, { spawnAt, contributorCount }: { spawnAt: number; contributorCount?: number }) {
  const tpl = pickFrom(noticeCfg().reserveMessages);
  if (!tpl) return;
  await sendNotice(client, fillNotice(tpl, {
    spawnAt,
    minutes: noticeCfg().minutesBefore ?? 0,
    contributorCount,
  }));
}

// 出沒前 minutesBefore 分鐘的小通知（召喚場與週六固定場共用）。
export async function announcePreNotice(client: Client, { spawnAt, source, contributorCount }: { spawnAt: number; source?: BossSpawnSource | "saturday" | null; contributorCount?: number }) {
  const nc = noticeCfg();
  const tpl = pickFrom(source === "saturday" ? nc.saturdayMessages : nc.summonMessages);
  if (!tpl) return;
  const minutes = Math.max(1, Math.round((spawnAt - Date.now()) / 60000));
  await sendNotice(client, fillNotice(tpl, { spawnAt, minutes, contributorCount }));
}

// 出場公告刻意只講「開打前要知道的三件事」：牠多硬、打到什麼時候、每人能砍幾刀。
// 技能 / 事件 / 號角併成一塊「戰場變數」，獎勵只寫最高檔與分潤規則——
// 完整的檔位表在戰鬥中的攻擊結果與結算公告都會再出現，出場公告再列一次只會洗掉重點。
function statField(bossDoc: BossEventDoc): APIEmbedField {
  const mode = bossDoc.scaling?.mode;
  let basis = "";
  if (mode === "player_forecast") {
    basis = `\n-# 依 ${bossDoc.scaling?.regulars} 名常客近 ${bossDoc.scaling?.sample_fights} 場的平均輸出換算`;
  } else if (bossDoc.participant_basis != null) {
    basis = mode === "adaptive"
      ? `\n-# 依 ${bossDoc.participant_basis} 名預估參戰者 × 近期實際輸出換算`
      : `\n-# 依 ${bossDoc.participant_basis} 名預估參戰者 × 社群平均戰力換算`;
  }
  const bars = bossBars.totalOf(bossDoc);
  const barText = bars > 1 ? `（分 **${bars}** 條血）` : "";
  return {
    name: "💖 血量",
    value: `**${(bossDoc.max_hp ?? 0).toLocaleString()}**${barText}${basis}`,
    inline: true,
  };
}

function deadlineField(bossDoc: BossEventDoc): APIEmbedField {
  // ends_at 為 null＝無時限場（招喚場 durationMinutes 設 0 時），待到被擊殺為止。
  return bossDoc.ends_at != null
    ? { name: "⏳ 戰鬥結束", value: `<t:${Math.floor(bossDoc.ends_at / 1000)}:R>`, inline: true }
    : { name: "⏳ 討伐期限", value: "無時限，待到被擊殺", inline: true };
}

function attackField(bossDoc: BossEventDoc): APIEmbedField {
  const limit = bossEngine.baseAttackLimitFor(bossDoc);
  return {
    name: "⚔️ 出刀",
    value: `每人 **${limit}** 次\n-# 不用等冷卻，一次最多連擊 ${boss?.maxHitsPerCommand ?? 3} 刀`,
    inline: true,
  };
}

// 戰場變數＝戰鬥中會突然改寫規則的三件事，各一行講完就好。
function battlefieldField(bossDoc: BossEventDoc): APIEmbedField | null {
  const lines: string[] = [];
  const skills = (boss?.skills?.enabled ? bossSkills.castableSkills() : [])
    .map((s) => `${s.emoji} ${s.name}`)
    .join("・");
  if (skills) lines.push(`**魔王技能**　${skills}`);

  const events = (boss?.playerEvents?.enabled ? boss.playerEvents.list || [] : [])
    .map((e) => `${e.emoji} ${e.name}`)
    .join("・");
  if (events) lines.push(`**攻擊事件**　${events}`);

  const total = bossBars.totalOf(bossDoc);
  if (total > 1) {
    const burst = bossSkills.skillDef(bossBars.bcfg().burstSkill);
    lines.push(
      `**🩸 分段血條**　每打爆 1 條血：即時分 ${bossBars.poolPerBar(bossDoc).toLocaleString()} 逼幣獎勵池`
      + (burst ? `＋${burst.emoji} ${burst.name} ${burst.durationSec} 秒（全場 ×${burst.damageTakenMult}）` : ""),
    );
  }
  const rcfg = boss?.rally || {};
  if (bossBars.rallyEnabled(bossDoc)) {
    lines.push(
      `**📣 反攻號角**　每打爆 ${rcfg.everyBars ?? 0} 條血 → 全員出刀次數 +${rcfg.attackBonus ?? 0}`
      + `（最多 ${rcfg.maxRallies ?? 0} 次）`,
    );
  }
  if (!lines.length) return null;
  return {
    name: "🎲 戰場變數",
    value: `${lines.join("\n")}\n-# 技能每隔幾分鐘發動一次，攻擊事件每刀都有機會觸發——看到公告就知道該衝還是該等。`,
    inline: false,
  };
}

// 獎勵只講「出手就有」與「打贏才有」兩句，檔位細節留給結算公告。
function rewardField(): APIEmbedField | null {
  const tiers = [...(boss?.rewards?.participation?.tiers || [])]
    .sort((a, b) => (a.minDamage ?? 0) - (b.minDamage ?? 0));
  if (!tiers.length) return null;
  const bottom = tiers[0];
  const top = tiers[tiers.length - 1];
  const topGains = [`${(top.coins || 0).toLocaleString()} 金幣`, `${top.xp || 0} 經驗`];
  if (top.rare > 0) topGains.push(`✨ 傳說碎片 ×${top.rare}`);
  if (top.diamond > 0) topGains.push(`💎 鑽石 ×${top.diamond}`);
  const poolPct = Math.round((boss?.rewards?.poolRatio ?? 0) * 100);
  return {
    name: "🎖️ 獎勵",
    value: `**出手就有**　${(bottom.coins || 0).toLocaleString()} 金幣起，傷害越高檔位越高`
      + `（最高 ${top.emoji} ${top.name}：${topGains.join("・")}）\n`
      + `**打爆血條就有**　血量 ×${poolPct}% 的獎勵池按條分、排名掉落依打爆比例發——逃走也不白打\n`
      + `**擊敗才有**　擊殺紅利、尾刀與首刀獎、稱號`,
    inline: false,
  };
}

export async function announceSpawn(client: Client, bossDoc: BossEventDoc, opts: { summon?: boolean; contributorCount?: number } = {}) {
  const intro = opts.summon
    ? (boss?.summon?.summonIntro || "討伐能量集滿，魔王被喚醒了！")
    : (pickFrom(boss?.spawnIntros) || "傳說中的存在現身了！");
  const battlefield = battlefieldField(bossDoc);
  const reward = rewardField();

  const embed = new EmbedBuilder()
    .setColor(0xe74c3c)
    .setTitle(`${opts.summon ? "🔮 " : ""}${bossDoc.emoji} ${bossDoc.name} 出現！`)
    .setDescription(intro)
    .addFields(
      statField(bossDoc),
      deadlineField(bossDoc),
      attackField(bossDoc),
      ...(battlefield ? [battlefield] : []),
      ...(reward ? [reward] : []),
    )
    .setFooter({
      text: opts.summon
        ? `由社群 ${opts.contributorCount || 0} 位冒險者喚醒 · /魔王 攻擊 一起討伐！`
        : "輸入 /魔王 攻擊 一起討伐！",
    });

  // 出場公告同步到戰鬥頻道與編年史頻道（結算公告同樣走兩邊）。
  const payload = { embeds: [embed], allowedMentions: { parse: [] } };
  const liveCh = await resolveChannel(client, boss?.announceChannelId);
  if (liveCh) await liveCh.send(payload).catch(() => {});
  if (boss?.chronicleChannelId && boss.chronicleChannelId !== boss.announceChannelId) {
    const chronicleCh = await resolveChannel(client, boss.chronicleChannelId);
    if (chronicleCh) await chronicleCh.send(payload).catch(() => {});
  }

  // 召喚後立即建立置頂即時看板
  bossBoard.scheduleRefresh(client, bossDoc.guild_id, true);
}

export async function announcePhase(client: Client, bossDoc: BossEventDoc, newPhase: string) {
  const ch = await resolveChannel(client, boss?.announceChannelId);
  if (!ch) return;
  const tpl = (boss?.phaseAnnouncements as Record<string, string | undefined>)?.[newPhase];
  if (!tpl) return;
  const text = tpl.replace(/\{name\}/g, bossDoc.name ?? "");
  await ch.send({ content: text, allowedMentions: { parse: [] } }).catch(() => {});
}

// 魔王技能 / 脫戰回血的即時播報。events 由 bossSkills.tick 或攻擊結果（破甲）帶出來。
type SkillEvent = { text?: string | null; hint?: string | null };

export async function announceSkillEvents(client: Client, events: (SkillEvent | null | undefined)[] | null | undefined) {
  const list = (events || []).filter((e): e is SkillEvent & { text: string } => !!e?.text);
  if (!list.length) return;
  const ch = await resolveChannel(client, boss?.announceChannelId);
  if (!ch) return;
  for (const e of list) {
    const content = e.hint ? `${e.text}\n${e.hint}` : e.text;
    await ch.send({ content, allowedMentions: { parse: [] } }).catch(() => {});
  }
}

export async function announceCombo(client: Client, bossDoc: BossEventDoc, userId: string) {
  const ch = await resolveChannel(client, boss?.announceChannelId);
  if (!ch) return;
  const tpl = boss?.comboAnnouncement || "⚡ Combo 滿格！（<@{user}>）";
  const text = tpl.replace(/\{user\}/g, userId).replace(/\{name\}/g, bossDoc.name ?? "");
  await ch.send({ content: text, allowedMentions: { parse: [] } }).catch(() => {});
}

// 唯一的呼叫端 bossSettlement.settleAndAnnounce 在 settleBoss 回 null 時就 return 了，
// 所以這裡一定拿得到完整的結算結果。
export async function announceSettlement(client: Client, settlement: BossSettlement) {
  const guild = settlement?.bossDoc?.guild_id
    ? client.guilds.cache.get(settlement.bossDoc.guild_id)
    : null;
  const container = buildSettlementContainer({ ...settlement, guild });
  const payload: MessageCreateOptions = {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
  const liveCh = await resolveChannel(client, boss?.announceChannelId);
  if (liveCh) await liveCh.send(payload).catch(() => {});
  if (boss?.chronicleChannelId && boss.chronicleChannelId !== boss.announceChannelId) {
    const chronicleCh = await resolveChannel(client, boss.chronicleChannelId);
    if (chronicleCh) await chronicleCh.send(payload).catch(() => {});
  }

  // 戰鬥結束：移除置頂看板（結算公告已取代它）
  if (settlement?.bossDoc?.guild_id) {
    await bossBoard.finalize(client, settlement.bossDoc.guild_id);
  }
}

