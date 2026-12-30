import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SectionBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import type { Guild } from "discord.js";
import { boss, craft } from "../../config";
import { COIN_EMOJI } from "../../constants/coin";
import { plainifyUserMentions } from "../../utils/plainifyUserMentions";
import * as bossEngine from "./bossEngine";
import * as bossSkills from "./bossSkills";
import * as bossBars from "./bossBars";
import * as bossPlayerEvents from "./bossPlayerEvents";
import * as bossItems from "./bossItems";
import type { BossItemDef } from "./bossItems";
import * as bossSpawnWindow from "./bossSpawnWindow";
import * as dungeonService from "../mining/dungeonService";
import { materialLabel } from "../mining/craftMaterials";
import type { BossEventDoc, MiningProfileDoc } from "../../types/db";
import type { StaminaTier } from "../mining/dungeonService";
import type {
  BossPayout,
  BossSettlement,
  ParticipationTier,
} from "./bossTypes";
import * as bossPlayerStats from "./bossPlayerStats";
import type { RankingRow } from "./bossPlayerStats";

type AttackResult = Awaited<ReturnType<typeof bossEngine.applyAttack>>;
/** 成功的那一刀；失敗支由指令層先攔下來，不會走到 view。 */
type AttackHit = Extract<AttackResult, { ok: true }>;
type ItemUseResult = Awaited<ReturnType<typeof bossItems.useItem>>;
type AmmoState = Awaited<ReturnType<typeof bossEngine.sealingAmmoState>>;
type ItemInventory = Awaited<ReturnType<typeof bossItems.inventory>>;
type SummonProgress = Awaited<ReturnType<typeof import("./bossSummon").progress>>;
type BuffInfo = AttackHit["buffInfo"];
type ScaledHp = Awaited<ReturnType<typeof bossEngine.computeScaledHp>>;
type Forecast = Awaited<ReturnType<typeof bossPlayerStats.forecast>>;
type RecentFight = Awaited<
  ReturnType<typeof bossPlayerStats.recentFights>
>["fights"][number];

// 「召喚場什麼時候會出現」的統一說法：出沒時段與預告都從 config 讀，各處共用一份，
// 免得改了時段之後某個角落還印著舊時間。
export function summonWindowHint() {
  if (!bossSpawnWindow.enabled()) {
    return "多打 /地下城 累積討伐能量就能提前召喚一隻額外魔王。";
  }
  const mins = bossSpawnWindow.noticeMinutes();
  const noticeText = mins > 0 ? `，出沒前 ${mins} 分鐘會在通知頻道預告` : "";
  return `社群召喚的魔王固定在台灣時間 ${bossSpawnWindow.windowLabel()} 之間隨機出沒${noticeText}；`
    + "多打 /地下城 累積討伐能量就能召喚。";
}

function nameOf(guild: Guild | null | undefined, userId: string): string {
  return plainifyUserMentions(guild, `<@${userId}>`);
}

const COLOR_NORMAL = 0xe67e22;
const COLOR_BROKEN = 0xf39c12;
const COLOR_ENRAGED = 0xc0392b;
const COLOR_VICTORY = 0x2ecc71;
const COLOR_EXPIRED = 0x7f8c8d;
const COLOR_ERROR = 0xe74c3c;
const COLOR_AMMO = 0x9b59b6;

export function phaseColor(phase: string | undefined): number {
  if (phase === "enraged") return COLOR_ENRAGED;
  if (phase === "broken") return COLOR_BROKEN;
  return COLOR_NORMAL;
}

function rageLine(stacks: number | undefined, counterRate: number | undefined): string | null {
  if (!stacks || stacks <= 0) return null;
  return `-# 😡 魔王怒氣 Lv.${stacks} — 反擊率升至 ${Math.round((counterRate || 0) * 100)}%（越打越兇）`;
}

export function phaseLabel(phase: string | undefined): string {
  // config 沒有對應標籤時就原樣回 phase（實際的 boss doc 一定帶 phase）。
  const phases = boss?.phases as Record<string, { label?: string } | undefined>;
  return ((phase ? phases?.[phase]?.label : null) || phase) as string;
}

// 場上生效中的魔王技能。攻擊結果 / 戰況 / 看板共用同一份文字。
function addSkillLines(container: ContainerBuilder, bossDoc: BossEventDoc) {
  const lines = bossSkills.statusLines(bossDoc);
  if (!lines.length) return;
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`**🎲 魔王狀態**\n${lines.join("\n")}`),
  );
}

export function hpBar(current: number, max: number, len = 16): string {
  const ratio = max > 0 ? Math.max(0, Math.min(1, current / max)) : 0;
  const filled = Math.round(ratio * len);
  return "█".repeat(filled) + "░".repeat(len - filled) + ` ${current.toLocaleString()}/${max.toLocaleString()}`;
}

// 分段血條場顯示「第 N 條血 + 這條還剩多少」，舊的單條場退回原本的長血條。
export function hpBlock(b: BossEventDoc): string {
  return bossBars.hpBlock(b, hpBar);
}

// 這一刀推進了當前血條多少——總血量很厚的時候，玩家靠這個看見自己的貢獻。
function hitPctLine(result: Pick<AttackHit, "hitBarPct">): string | null {
  if (result?.hitBarPct == null) return "";
  return `\n-# 🩸 這一刀打掉本條血的 **${result.hitBarPct}%**`;
}

// 打爆血條 / 反攻號角：跟著打出那一刀的結果一起出現。
function addBarEventLines(container: ContainerBuilder, events: AttackHit["barEvents"]) {
  for (const e of events || []) {
    if (!e?.text) continue;
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(e.hint ? `${e.text}\n${e.hint}` : e.text),
    );
  }
}

// 戰況面板：我在「這條血」排第幾、打爆時預估分到多少。
function barStandingLine(b: BossEventDoc, userId: string, displayName: string): string | null {
  const st = bossBars.myBarStanding(b, userId);
  if (!st) return null;
  const bar = `第 ${st.index + 1} 條血`;
  if (!st.rank) {
    return `-# 💰 ${bar}打爆時會分掉 ${st.pool.toLocaleString()} 逼幣（依這條血的傷害占比）——${displayName} 還沒在這條出手`;
  }
  return `-# 💰 ${displayName} 在${bar}排第 **${st.rank}/${st.count}**，現在打爆可分到約 **${st.coins.toLocaleString()}** 逼幣（獎勵池 ${st.pool.toLocaleString()}）`;
}

function attackButton(userId: string): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(`boss_attack_${userId}`)
    .setLabel("再次攻擊")
    .setEmoji("⚔️")
    .setStyle(ButtonStyle.Danger);
}

function infoButton(userId: string): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(`boss_info_${userId}`)
    .setLabel("查看戰況")
    .setEmoji("📊")
    .setStyle(ButtonStyle.Secondary);
}

// 封魔彈藥：庫存可事先囤，但只能投入「正在場上的這隻魔王」，所以按鈕只長在戰鬥訊息上。
function sealingAmmoButton(userId: string, ammo: NonNullable<AmmoState>): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(`boss_ammo_${userId}`)
    .setLabel(`封魔彈藥 ×${ammo.count}`)
    .setEmoji("💥")
    .setStyle(ButtonStyle.Primary);
}

function ammoEffectText() {
  const acfg = boss?.sealingAmmo || {};
  return `攻擊次數 +${acfg.attackLimitBonus || 0}・傷害 +${acfg.bossDamagePct || 0}%`;
}

// 出刀上限的來源拆解：庫存與彈藥各加了幾刀寫清楚，玩家才看得出投彈真的有效。
function limitBreakdown(result: AttackHit): string {
  const bits: string[] = [];
  if (result?.bonusAttacks > 0) bits.push(`庫存 +${result.bonusAttacks}`);
  if (result?.ammoAttacks > 0) bits.push(`彈藥 +${result.ammoAttacks}`);
  return bits.length ? `（含${bits.join("・")}）` : "";
}

// 打造指引：材料清單取自合成配方（唯一真實來源），避免與 boss.json 的複本分岔。
function ammoCraftHint() {
  const acfg = boss?.sealingAmmo || {};
  const recipe = (craft?.recipes || []).find((r) => r.result?.type === "sealing_ammo");
  const mats = Object.entries(recipe?.materials || {})
    .map(([mat, qty]) => materialLabel(mat, qty))
    .join("・");
  return `到 \`/裝備 分頁:合成\` →「🛤️ 活動」打造：${mats}＋${(acfg.coinCost || 0).toLocaleString()} 逼幣，庫存上限 ${acfg.maxStock ?? 1} 個（用掉才能再做）`;
}

// 投彈入口說明：合成成功訊息、背包、戰況都指向這一段，避免各自寫一份而分岔。
export function ammoUsageHint() {
  return `魔王在場時到 \`/魔王 戰況\` 按「💥 封魔彈藥」投入，該場${ammoEffectText()}（不會過期，單場限用 1 個）`;
}

// 戰況面板的彈藥狀態行：已投入 / 手上有幾個 / 一個都沒有各講清楚，不要只在有貨時才提。
export function ammoStatusLine(ammo: AmmoState | null | undefined): string | null {
  if (!ammo?.enabled) return null;
  if (ammo.active) return `-# 💥 封魔彈藥已投入本場：${ammoEffectText()}（單場限用 1 個）`;
  if (ammo.count > 0) {
    return `-# 💥 持有封魔彈藥 **${ammo.count}** 個 — 按下方按鈕投入，本場${ammoEffectText()}`;
  }
  return `-# 💥 沒有封魔彈藥（投入後該場${ammoEffectText()}）——${ammoCraftHint()}`;
}

// 討伐道具：先開道具面板（boss_items_<ownerId>），由玩家挑要丟哪一個，不直接丟最貴的。
function bossItemsButton(userId: string, inv: NonNullable<ItemInventory>): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(`boss_items_${userId}`)
    .setLabel(`討伐道具 ×${inv.totalCount}`)
    .setEmoji("🎒")
    .setStyle(ButtonStyle.Primary);
}

// 打造指引：材料取自合成配方（唯一真實來源），與工坊顯示的不會分岔。
function bossItemCraftHint(def: BossItemDef) {
  const recipe = bossItems.recipeOf(def.key);
  const mats = Object.entries(recipe?.materials || {})
    .map(([mat, qty]) => materialLabel(mat, qty))
    .join("・");
  return `${mats}＋${(def.coinCost || 0).toLocaleString()} 逼幣`;
}

// 討伐道具的使用說明只寫一份：合成成功訊息（指令 / 工坊）、背包、戰況都指向這裡。
export function bossItemUsageHint(key: string) {
  const def = bossItems.itemDef(key);
  if (!def) return "魔王在場時到 `/魔王 道具` 丟出去";
  const effect = bossItems.effectLabel(def);
  return `魔王在場時到 \`/魔王 道具\` 丟出去：立刻造成${bossItems.damageLabel(def)}`
    + (effect ? `，並讓魔王陷入 ${effect}` : "")
    + `（單場最多 ${def.perBossUses ?? 1} 個，不消耗出刀次數與體力）`;
}

// 戰況面板的討伐道具狀態行：手上有幾個、本場還能丟幾個，沒有的時候也要講怎麼做。
function bossItemsStatusLine(inv: ItemInventory | null | undefined): string | null {
  if (!inv?.enabled) return null;
  if (inv.totalCount > 0) {
    const bits = inv.items
      .filter((i) => i.count > 0)
      .map((i) => `${i.def.emoji} ${i.def.name} ×${i.count}（本場還能丟 ${i.remaining}）`);
    return `-# 🎒 討伐道具：${bits.join("・")} — 按下方按鈕丟出去`;
  }
  const first = bossItems.itemList()[0];
  return first
    ? `-# 🎒 沒有討伐道具（丟出去立刻扣魔王血量，不佔出刀次數）——`
      + `到 \`/裝備 分頁:合成\` →「💥 討伐」打造 ${first.emoji} ${first.name}：${bossItemCraftHint(first)}`
    : null;
}

// 先開藥水選擇面板（boss_potion_<ownerId>），由玩家挑小 / 中 / 大，不直接灌下最大的一瓶。
function staminaPotionButton(userId: string): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(`boss_potion_${userId}`)
    .setLabel("喝體力藥水")
    .setEmoji("🧪")
    .setStyle(ButtonStyle.Success);
}

// 攻擊結果附帶的「目前戰力加成」區塊：攻擊力 + 食物 buff + 公會世界王加成 + Combo。
function buffBlockContent(buffInfo: BuffInfo | null | undefined, displayName: string) {
  if (!buffInfo) return null;
  const lines = [
    `⚔️ 攻擊力 **${buffInfo.atk}**${buffInfo.luckBonus > 0 ? `　🍀 幸運 +${Math.round(buffInfo.luckBonus * 100)}%` : ""}`,
  ];
  for (const f of buffInfo.foodBuffs || []) {
    lines.push(`${f.emoji} **${f.name}**：${f.desc}${f.expire}`);
  }
  const gbits: string[] = [];
  if (buffInfo.bossAtkPct > 0) gbits.push(`攻擊力 +${Math.round(buffInfo.bossAtkPct * 100)}%`);
  if (buffInfo.bossDmgPct > 0) gbits.push(`傷害 +${buffInfo.bossDmgPct}%`);
  if (gbits.length) lines.push(`🏰 公會世界王加成：${gbits.join("・")}`);
  if (buffInfo.ammoActive) lines.push(`💥 **封魔彈藥生效中**：本場${ammoEffectText()}`);
  if (buffInfo.comboActive) lines.push(`⚡ Combo 加成生效中（×${boss?.combo?.bonusMult ?? 1.3}）`);
  if (!(buffInfo.foodBuffs || []).length) {
    lines.push("-# 沒有食物 buff — 用 /烹飪 煮「地下城 ATK / 全屬性」料理，打魔王更痛");
  }
  return `**🍽️ ${displayName} 的戰力加成**\n${lines.join("\n")}`;
}

// 戰鬥中即時提示「目前參加獎檔位 + 離下一檔還差多少傷害」，讓玩家看得到繼續打的回報。
function participationProgressLine(myDamage: number): string | null {
  const tiers = [...(boss?.rewards?.participation?.tiers || [])]
    .sort((a, b) => (a.minDamage ?? 0) - (b.minDamage ?? 0));
  const current = bossEngine.participationTier(myDamage);
  if (!current) return null;
  const next = tiers.find((t) => myDamage < (t.minDamage ?? 0));
  const gains = [`${(current.coins || 0).toLocaleString()} ${COIN_EMOJI}`, `${current.xp || 0} 經驗`];
  if (current.rare > 0) gains.push(`✨ 傳說碎片 ×${current.rare}`);
  if (current.diamond > 0) gains.push(`💎 鑽石 ×${current.diamond}`);
  const tail = next
    ? `　再 ${(next.minDamage - myDamage).toLocaleString()} 傷害升到 ${next.emoji} ${next.name}`
    : "　已是最高檔";
  return `-# 🎖️ 參加獎 ${current.emoji} **${current.name}**（本場傷害 ${myDamage.toLocaleString()}）：${gains.join("・")}${tail}`;
}

// 這一刀觸發的隨機事件（戰吼 / 隕石 / 錢袋…）：文字由 config 模板即時套用，
// 玩家名字與實際數值在這裡才填，engine 只負責算。
function playerEventLine(result: AttackHit | null | undefined, displayName: string) {
  const pe = result?.playerEvent;
  if (!result || !pe?.def) return null;
  return bossPlayerEvents.describe(pe.def, {
    displayName,
    damage: result.damage,
    stamina: pe.stamina,
    coins: pe.coins,
  });
}

function addPlayerEventBlock(
  container: ContainerBuilder,
  result: AttackHit | null | undefined,
  displayName: string,
) {
  const line = playerEventLine(result, displayName);
  if (!line) return;
  container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**🎲 攻擊事件！**\n${line}`));
}

// 玩家自己身上還生效的事件效果（只有自己吃得到，跟魔王狀態分開列）。
function addPlayerFxLines(
  container: ContainerBuilder,
  labels: string[] | null | undefined,
  displayName: string,
) {
  if (!labels?.length) return;
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`**✨ ${displayName} 的狀態**\n${labels.join("\n")}`),
  );
}

function addParticipationLine(container: ContainerBuilder, myDamage: number) {
  const line = participationProgressLine(myDamage);
  if (line) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(line));
}

function addBuffBlock(
  container: ContainerBuilder,
  buffInfo: BuffInfo | null | undefined,
  displayName: string,
) {
  const content = buffBlockContent(buffInfo, displayName);
  if (!content) return;
  container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
}

// 攻擊結果 / 戰況共用的操作按鈕列：能攻擊時放「再次攻擊」，一律附喝藥水 + 查戰況。
// 手上有沒投入的封魔彈藥時多一顆投彈鈕（本場已投入或庫存為 0 就不占版面）。
// ActionRow 最多 5 顆按鈕：攻擊 / 封魔彈藥 / 討伐道具 / 體力藥水 / 戰況，剛好塞滿，
// 再加東西就得拆第二排。
function actionRow(userId: string, { canAttack, staminaEmpty, ammo, items }: { canAttack?: boolean; staminaEmpty?: boolean; ammo?: AmmoState | null; items?: ItemInventory | null } = {}) {
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (canAttack) {
    const btn = attackButton(userId);
    if (staminaEmpty) btn.setDisabled(true);
    row.addComponents(btn);
  }
  if (ammo?.enabled && !ammo.active && ammo.count > 0) {
    row.addComponents(sealingAmmoButton(userId, ammo));
  }
  if (items?.enabled && items.totalCount > 0) {
    row.addComponents(bossItemsButton(userId, items));
  }
  row.addComponents(staminaPotionButton(userId), infoButton(userId));
  return row;
}

export function buildAttackResultContainer({ userId, displayName, result }: { userId: string; displayName: string; result: AttackHit }) {
  const b = result.boss;
  const phase = result.phaseAfter;
  const color = result.killed ? COLOR_VICTORY : phaseColor(phase);
  const container = new ContainerBuilder().setAccentColor(color);

  if (result.isCounter) {
    const messages = boss?.counterMessages || ["{name} 反擊了 **{user}**！"];
    const text = messages[Math.floor(Math.random() * messages.length)]
      .replace(/\{name\}/g, b.name)
      .replace(/\{user\}/g, displayName);
    container
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ${b.emoji} ${displayName} 被反擊了！\n${text}`,
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**${b.emoji} ${b.name} 狀態**（${phaseLabel(phase)}）\n${hpBlock(b)}`,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**${displayName}** 的狀態\n🔋 體力：${result.stamina}/${result.staminaMax}（被反擊額外 -1）\n⚔️ 本場攻擊次數：${result.attackCount}/${result.attackLimit}${limitBreakdown(result)}`,
        ),
      );
    const rl = rageLine(result.rageStacks, result.counterRate);
    if (rl) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(rl));
  } else if (result.killed) {
    container
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# 🏆 ${displayName} 的致命一擊！\n**${displayName}** 對 **${b.emoji} ${b.name}** 造成 **${result.damage.toLocaleString()}** 點傷害，給予最後一擊！`,
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `🐉 **${b.name}** 被 **${displayName}** 擊敗了！結算公告即將發布。`,
        ),
      );
  } else {
    const phaseChangeLine = result.phaseChanged
      ? `\n💥 **進入 ${phaseLabel(phase)} 階段！**`
      : "";
    const comboLine = result.comboTriggered
      ? `\n⚡ **觸發 Combo！全場傷害 ×${(boss?.combo?.bonusMult ?? 1.3)} 持續 ${(boss?.combo?.durationSec ?? 120)} 秒！**`
      : result.comboActive
        ? `\n⚡ Combo 進行中（×${(boss?.combo?.bonusMult ?? 1.3)}）`
        : "";
    const firstStrikeLine = result.firstStrike ? `\n🥇 **首刀命中！結算時可獲得首刀獎勵**` : "";
    const critLine = result.isCrit ? `\n💥 **會心一擊！傷害 ×${boss?.crit?.damageMult ?? 2}**` : "";
    const targetedLine = result.targeted
      ? `\n-# 🎯 **${displayName}** 是目前的傷害王，魔王火力鎖定你（反擊率 +${Math.round((boss?.aggro?.counterBonus ?? 0) * 100)}%）`
      : "";
    const hitTitle = result.isCrit ? "💥 會心一擊！" : "⚔️ 攻擊命中！";
    container
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ${hitTitle}${displayName} 出手\n**${displayName}** 對 **${b.emoji} ${b.name}** 造成 **${result.damage.toLocaleString()}** 點傷害！${critLine}${firstStrikeLine}${phaseChangeLine}${comboLine}${targetedLine}${hitPctLine(result)}`,
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**${b.emoji} ${b.name} 狀態**（${phaseLabel(phase)}）\n${hpBlock(b)}`,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**${displayName}** 的狀態\n🔋 體力：${result.stamina}/${result.staminaMax}\n⚔️ 本場攻擊次數：${result.attackCount}/${result.attackLimit}${limitBreakdown(result)}${result.xpGained > 0 ? `\n✨ 經驗 +${result.xpGained}` : ""}`,
        ),
      );
    if (result.sameUserStreak > 1) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 連續攻擊衰減中（×${Math.max(boss?.combo?.sameUserMinMult ?? 0.5, 1 - (result.sameUserStreak - 1) * (boss?.combo?.sameUserDecay ?? 0.1)).toFixed(2)}）— 換別人接力可累積 Combo`,
        ),
      );
    }
    const rl = rageLine(result.rageStacks, result.counterRate);
    if (rl) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(rl));
  }

  if (!result.killed) {
    addPlayerEventBlock(container, result, displayName);
    addBarEventLines(container, result.barEvents);
    if (result.skillBroken?.text) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(result.skillBroken.text),
      );
    }
    addSkillLines(container, result.boss);
    addPlayerFxLines(container, result.playerFxLabels, displayName);
    const barLine = barStandingLine(result.boss, userId, displayName);
    if (barLine) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(barLine));
    addParticipationLine(container, result.myDamage);
    addBuffBlock(container, result.buffInfo, displayName);
    container.addActionRowComponents(
      actionRow(userId, {
        canAttack: result.attackCount < result.attackLimit,
        staminaEmpty: result.stamina <= 0,
        ammo: result.ammo,
      }),
    );
  }
  return container;
}

export function buildComboResultContainer({ userId, displayName, hits, stopReason }: { userId: string; displayName: string; hits: AttackHit[]; stopReason?: string | null }) {
  const last = hits[hits.length - 1];
  const b = last.boss;
  const phase = last.phaseAfter;
  const killed = hits.some((h) => h.killed);
  const lowStamina = !killed && last.stamina <= 1;
  const color = killed ? COLOR_VICTORY : lowStamina ? COLOR_ERROR : phaseColor(phase);
  const container = new ContainerBuilder().setAccentColor(color);

  const totalDamage = hits.reduce((s, h) => s + (h.damage || 0), 0);
  const totalXp = hits.reduce((s, h) => s + (h.xpGained || 0), 0);
  const counters = hits.filter((h) => h.isCounter).length;
  const phaseChange = hits.find((h) => h.phaseChanged);
  const comboTriggered = hits.some((h) => h.comboTriggered);

  const headline = killed
    ? `# 🏆 ${displayName} 的致命一擊！\n**${displayName}** 連擊 ${hits.length} 刀，最終擊敗 **${b.emoji} ${b.name}**！`
    : lowStamina
      ? `# ⚠️ ${displayName} 體力低落\n**${displayName}** 連擊 ${hits.length} 刀，對 **${b.emoji} ${b.name}** 造成共 **${totalDamage.toLocaleString()}** 點傷害！`
      : `# ⚔️ ${displayName} 連擊 ${hits.length} 刀！\n**${displayName}** 對 **${b.emoji} ${b.name}** 造成共 **${totalDamage.toLocaleString()}** 點傷害！`;
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(headline));
  if (hits.some((h) => h.firstStrike)) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`🥇 **${displayName} 首刀命中！結算時可獲得首刀獎勵**`),
    );
  }

  const hitLines = hits.map((h, i) => {
    if (h.isCounter) return `**第 ${i + 1} 刀** 被反擊（-2 體力）`;
    const extras: string[] = [];
    if (h.isCrit) extras.push(`💥 會心`);
    if (h.phaseChanged) extras.push(`進入 ${phaseLabel(h.phaseAfter)}`);
    if (h.comboTriggered) extras.push(`⚡ 觸發 Combo`);
    if (h.barEvents?.some((e) => e.type === "bar_break")) extras.push(`💥 打爆血條`);
    return `**第 ${i + 1} 刀** ${h.damage.toLocaleString()} 傷害${extras.length ? "（" + extras.join("、") + "）" : ""}`;
  });
  container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${hitLines.join("\n")}${totalXp > 0 ? `\n✨ 本次共獲得經驗 +${totalXp}` : ""}${hitPctLine({ hitBarPct: bossBars.hitPctOfBar(b, totalDamage) })}`,
      ),
    );

  if (!killed) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**${b.emoji} ${b.name} 狀態**（${phaseLabel(phase)}）\n${hpBlock(b)}`,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**${displayName}** 的狀態\n🔋 體力：${last.stamina}/${last.staminaMax}${counters > 0 ? `（${counters} 次被反擊）` : ""}\n⚔️ 本場攻擊次數：${last.attackCount}/${last.attackLimit}${limitBreakdown(last)}`,
        ),
      );
    const rl = rageLine(last.rageStacks, last.counterRate);
    if (rl) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(rl));
    if (last.targeted) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 🎯 **${displayName}** 是目前的傷害王，魔王火力鎖定你（反擊率 +${Math.round((boss?.aggro?.counterBonus ?? 0) * 100)}%）`,
        ),
      );
    }
  }

  const stopHint = (stopReason
    ? ({
      stamina_drained: `已自動停止：${displayName} 體力歸零`,
      attack_limit_reached: `已自動停止：${displayName} 用完本場攻擊次數`,
      killed: null,
    } as Record<string, string | null>)[stopReason]
    : null);
  if (stopHint) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${stopHint}`));
  } else if (lowStamina) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${displayName} 體力低落，建議等回復再戰`));
  }

  if (!killed) {
    const eventLines = hits
      .map((h) => playerEventLine(h, displayName))
      .filter(Boolean);
    if (eventLines.length) {
      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`**🎲 攻擊事件！**\n${eventLines.join("\n")}`),
        );
    }
    for (const h of hits) addBarEventLines(container, h.barEvents);
    const broken = hits
      .map((h) => h.skillBroken)
      .filter((s): s is NonNullable<AttackHit["skillBroken"]> & { text: string } => !!s?.text);
    for (const s of broken) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(s.text));
    }
    addSkillLines(container, last.boss);
    addPlayerFxLines(container, last.playerFxLabels, displayName);
    const barLine = barStandingLine(last.boss, userId, displayName);
    if (barLine) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(barLine));
    addParticipationLine(container, last.myDamage);
    addBuffBlock(container, last.buffInfo, displayName);
    container.addActionRowComponents(
      actionRow(userId, {
        canAttack: last.attackCount < last.attackLimit,
        staminaEmpty: last.stamina <= 0,
        ammo: last.ammo,
      }),
    );
  }

  return { container, killed, phaseChange, comboTriggered };
}

export function buildInfoContainer({
  userId,
  displayName,
  boss: b,
  ranking,
  totalDamage,
  comboActive,
  guild,
  ammo,
  items,
}: {
  userId: string;
  displayName: string;
  boss: BossEventDoc;
  ranking: RankingRow[];
  totalDamage: number;
  comboActive?: boolean;
  guild?: Guild | null;
  ammo?: AmmoState | null;
  items?: ItemInventory | null;
}) {
  const phase = b.phase || "normal";
  // ends_at 為 null＝無時限場（招喚場 durationMinutes 設 0 時），待到被擊殺為止。
  const noLimit = b.ends_at == null;
  const remainMs = noLimit ? 0 : Math.max(0, (b.ends_at as number) - Date.now());
  const remainMin = Math.floor(remainMs / 60000);
  const remainSec = Math.floor((remainMs % 60000) / 1000);
  const container = new ContainerBuilder().setAccentColor(phaseColor(phase));
  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${b.emoji} ${b.name} — ${phaseLabel(phase)}`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**血量**\n${hpBlock(b)}`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${noLimit ? "⏰ 討伐期限：無時限，待到被擊殺" : `⏰ 剩餘時間：${remainMin}m ${remainSec}s`}${comboActive ? `\n⚡ Combo 進行中（×${boss?.combo?.bonusMult ?? 1.3}）` : ""}`,
      ),
    );

  const infoRage = rageLine(bossEngine.rageState(b).stacks, bossEngine.effectiveCounterRate(b));
  if (infoRage) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(infoRage));
  }
  addSkillLines(container, b);
  addPlayerFxLines(container, bossPlayerEvents.statusLines(b, userId), displayName);
  const barLine = barStandingLine(b, userId, displayName);
  if (barLine) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(barLine));

  if (ranking?.length) {
    const top = ranking.slice(0, 5);
    const myIdx = ranking.findIndex((r) => r.userId === userId);
    const aggroOn = boss?.aggro?.enabled && ranking.length >= (boss?.aggro?.minParticipants ?? 2);
    const lines = top.map((r, i) => {
      const me = r.userId === userId ? "👉 " : "";
      const target = aggroOn && i === 0 ? " 🎯（魔王目標）" : "";
      return `${me}**#${i + 1}** ${nameOf(guild, r.userId)} — ${r.damage.toLocaleString()} 傷害${target}`;
    });
    if (myIdx >= 5) {
      const me = ranking[myIdx];
      lines.push(`-# ${displayName} 目前排第 ${myIdx + 1}：${me.damage.toLocaleString()} 傷害`);
    } else if (myIdx < 0) {
      lines.push(`-# ${displayName} 還沒出手，快去 /魔王 攻擊！`);
    }
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**傷害排行（總傷害 ${totalDamage.toLocaleString()}）**\n${lines.join("\n")}`,
        ),
      );
  }

  const ammoLine = ammoStatusLine(ammo);
  if (ammoLine) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(ammoLine));
  }
  const itemsLine = bossItemsStatusLine(items);
  if (itemsLine) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(itemsLine));
  }
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# 📋 ${displayName} 的戰況面板 — 按鈕只有你能按`),
  );
  container.addActionRowComponents(actionRow(userId, { canAttack: true, ammo, items }));
  return container;
}

// 喝體力藥水前的選瓶面板：列出小 / 中 / 大各持有幾瓶，玩家自己挑一瓶再喝。
// 每個 tier 的按鈕沿用背包的處理器（mining_use_stamina_potion_<tier>_<ownerId>）。
const POTION_TIERS: { tier: StaminaTier; emoji: string }[] = [
  { tier: "small", emoji: "🥤" },
  { tier: "medium", emoji: "🧴" },
  { tier: "large", emoji: "🍶" },
];

export function buildStaminaPotionPickerContainer({
  userId,
  displayName,
  profile,
  stamina,
  staminaMax: max,
}: {
  userId: string;
  displayName: string;
  profile?: MiningProfileDoc | null;
  stamina: number;
  staminaMax: number;
}) {
  const owned = POTION_TIERS.map((t) => {
    const meta = dungeonService.STAMINA_POTION_TIERS[t.tier];
    const restore = dungeonService.staminaPotionRestore(t.tier);
    // 體力藥水的庫存欄位名由 config 決定（stamina_potion_small…），動態取用。
    const counts = (profile || {}) as Record<string, number | undefined>;
    return {
      ...t,
      name: meta.name,
      count: counts[meta.field] || 0,
      restoreText: restore >= 9999 ? "補滿體力" : `恢復 ${restore} 點體力`,
    };
  });
  const total = owned.reduce((s, t) => s + t.count, 0);

  if (total <= 0) {
    return buildErrorContainer({
      title: "🧪 沒有體力藥水",
      body: `**${displayName}** 目前持有 0 瓶體力藥水。\n🔋 體力：**${stamina}/${max}**`,
      hint: "到 /商店 → 地下城道具 購買體力藥水（小 / 中 / 大）。",
    });
  }

  const container = new ContainerBuilder()
    .setAccentColor(COLOR_NORMAL)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 🧪 ${displayName} 要喝哪一種體力藥水？`),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`🔋 目前體力：**${stamina}/${max}**`),
    );

  const empty: string[] = [];
  for (const t of owned) {
    if (t.count <= 0) {
      empty.push(`${t.emoji} ${t.name}`);
      continue;
    }
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`mining_use_stamina_potion_${t.tier}_${userId}`)
          .setLabel(`${t.name} ×${t.count}：${t.restoreText}`)
          .setEmoji(t.emoji)
          .setStyle(ButtonStyle.Success),
      ),
    );
  }
  if (empty.length) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# 尚無：${empty.join("・")}`),
    );
  }
  return container;
}

// 討伐道具面板：每個道具一段文字 + 緊接著自己的「丟出去」按鈕（不要把按鈕全堆在最底下）。
// 持有 0 的道具不佔版面，統一收到底部一行。
export function buildBossItemsContainer({ userId, displayName, inv }: { userId: string; displayName: string; inv: ItemInventory & { boss: NonNullable<ItemInventory["boss"]> } }) {
  const b = inv.boss;
  const container = new ContainerBuilder()
    .setAccentColor(COLOR_AMMO)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🎒 ${displayName} 的討伐道具\n丟出去立刻扣 **${b.emoji} ${b.name}** 的血，不消耗出刀次數與體力。`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder());

  const empty: string[] = [];
  for (const item of inv.items) {
    if (item.count <= 0) {
      empty.push(`${item.def.emoji} ${item.def.name}`);
      continue;
    }
    const usable = item.remaining > 0;
    const lines = [
      `### ${item.def.emoji} ${item.def.name} ×${item.count}`,
      `💥 傷害：**${item.damage.toLocaleString()}**（${bossItems.damageBasis(item.def)}）`,
      usable
        ? `-# 本場還能丟 **${item.remaining}/${item.def.perBossUses ?? 1}** 個`
        : `-# 本場的 ${item.def.perBossUses ?? 1} 個已經丟完了，留到下一隻魔王`,
    ];
    const effect = bossItems.effectLabel(item.def);
    if (effect) lines.splice(2, 0, `✨ 附帶：魔王陷入 ${effect}`);
    if (item.def.flavor) lines.push(`-# ${item.def.flavor}`);
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join("\n")))
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(`boss_item_${userId}_${item.def.key}`)
            .setLabel(usable ? `丟出去（-${item.damage.toLocaleString()}）` : "本場已用完")
            .setEmoji("💥")
            .setStyle(usable ? ButtonStyle.Danger : ButtonStyle.Secondary)
            .setDisabled(!usable),
        ),
    );
  }

  if (empty.length) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# 尚無：${empty.join("・")}（到 \`/裝備 分頁:合成\` →「💥 討伐」打造）`),
    );
  }
  if (inv.items.some((i) => bossItems.debuffDefOf(i.def))) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${bossItems.NO_STACK_HINT}`),
    );
  }
  return container;
}

// 丟出道具的結果：傷害、魔王剩餘血量、附帶效果、剩餘庫存，再附上「繼續砍」的快捷。
export function buildBossItemUsedContainer({ userId, displayName, result }: { userId: string; displayName: string; result: Extract<ItemUseResult, { ok: true }> }) {
  const b = result.boss;
  const container = new ContainerBuilder()
    .setAccentColor(result.killed ? COLOR_VICTORY : COLOR_AMMO)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ${result.def.emoji} ${result.def.name} 命中！\n`
          + `**${displayName}** 對 **${b.emoji} ${b.name}** 造成 **${result.damage.toLocaleString()}** 傷害。`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**血量**\n${hpBlock(b)}`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `📊 你的累積傷害：**${(result.myDamage || 0).toLocaleString()}**\n`
          + `🎒 剩餘持有：**${result.countAfter}** 個（本場還能丟 ${Math.max(0, (result.limit ?? 1) - result.usedAfter)} 個）`,
      ),
    );

  addBarEventLines(container, result.barEvents);
  const debuffDef = result.debuff?.def;
  if (result.debuff && debuffDef) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `✨ **${debuffDef.emoji} ${debuffDef.name}** 已掛上魔王：`
          + `全場傷害 **×${debuffDef.damageTakenMult}**，<t:${Math.floor(result.debuff.expiresAt / 1000)}:R> 結束\n`
          + `-# ${bossItems.NO_STACK_HINT}`,
      ),
    );
  }
  if (result.playerFx) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`✨ 附帶效果：**${result.playerFx.name}** 已生效`),
    );
  }
  if (result.killed) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent("🏆 **最後一擊！** 結算公告馬上就來。"),
    );
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent("-# 道具傷害算進你的傷害排行，但不會回復出刀次數——記得繼續砍。"),
    );
    container.addActionRowComponents(actionRow(userId, { canAttack: true }));
  }
  return container;
}

// 使用失敗：每種原因都要寫清楚「為什麼不行」＋「現在能做什麼」。
export function buildBossItemErrorContainer(reason: string | undefined, { def, inv }: { def?: ReturnType<typeof bossItems.itemDef> | null; inv?: ItemInventory | null } = {}) {
  if (reason === "no_boss") {
    return buildErrorContainer({
      title: "🌙 現在沒有魔王在場",
      body: `討伐道具只能砸在「正在場上的魔王」身上。\n🎒 目前持有：**${inv?.totalCount || 0}** 個（不會過期，留到下一場）`,
      hint: `下一場固定魔王在 **週六 21:00**。${summonWindowHint()}`,
    });
  }
  if (reason === "no_stock") {
    return buildErrorContainer({
      title: `${def?.emoji || "🎒"} 沒有${def?.name || "討伐道具"}`,
      body: `你手上有 **0** 個${def?.name || "討伐道具"}，需要 **1** 個才能丟出去。`,
      hint: def ? `到 \`/裝備 分頁:合成\` →「💥 討伐」打造：${bossItemCraftHint(def)}（庫存上限 ${def.maxStock ?? 1} 個）` : undefined,
    });
  }
  if (reason === "used_up") {
    return buildErrorContainer({
      title: `${def?.emoji || "🎒"} 這場已經丟完了`,
      body: `**${def?.name || "討伐道具"}** 每場最多丟 **${def?.perBossUses ?? 1}** 個，你已經用完本場額度。`,
      hint: "手上剩下的留到下一隻魔王，或改丟其他種類的討伐道具。",
    });
  }
  if (reason === "expired") {
    return buildErrorContainer({
      title: "⏳ 魔王已經離場",
      body: "這場魔王剛剛結束了，道具沒有被消耗。",
    });
  }
  if (reason === "disabled") {
    return buildErrorContainer({
      title: "🔧 討伐道具未啟用",
      body: "這個伺服器目前沒有開放討伐道具。",
    });
  }
  return buildErrorContainer({
    title: "❌ 使用失敗",
    body: "出了點狀況，請稍後再試。",
  });
}

// 手上還有沒投入的彈藥時，把「投彈」直接掛在錯誤訊息上（最常見的情境：攻擊次數用完）。
export function addSealingAmmoOffer(container: ContainerBuilder, userId: string, ammo: AmmoState | null | undefined) {
  if (!ammo?.enabled || ammo.active || !(ammo.count > 0)) return container;
  return container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 💥 你還有 **${ammo.count}** 個封魔彈藥沒投入——投進去這場就${ammoEffectText()}`,
      ),
    )
    .addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(sealingAmmoButton(userId, ammo)));
}

export function buildSealingAmmoUsedContainer({ userId, displayName, result }: { userId: string; displayName: string; result: Extract<Awaited<ReturnType<typeof bossEngine.useSealingAmmo>>, { ok: true }> }) {
  const b = result.boss;
  return new ContainerBuilder()
    .setAccentColor(COLOR_AMMO)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 💥 封魔彈藥投入！\n**${displayName}** 把封魔彈藥灌進武器，準備轟 **${b.emoji} ${b.name}**。`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `⚔️ 本場攻擊次數 **+${result.attackLimitBonus}**\n`
          + `💥 世界王傷害 **+${result.bossDamagePct}%**\n`
          + `🎒 剩餘持有：**${result.countAfter}** 個`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 只對這一場有效，單場限用 1 個；用掉之後就能再打造下一個。",
      ),
    )
    .addActionRowComponents(actionRow(userId, { canAttack: true }));
}

// 投彈失敗：每種原因都要講清楚「為什麼不行」＋「現在該做什麼」。
export function buildSealingAmmoErrorContainer(reason: string | undefined, ammo: AmmoState | null | undefined) {
  const count = ammo?.count || 0;
  if (reason === "no_boss") {
    return buildErrorContainer({
      title: "🌙 現在沒有魔王在場",
      body: `封魔彈藥只能投進「正在場上的魔王」，沒辦法先開好等下一場。\n🎒 目前持有：**${count}** 個（不會過期，會留到下一場）`,
      hint: `下一場固定魔王在 **週六 21:00**。${summonWindowHint()}`,
    });
  }
  if (reason === "no_ammo") {
    return buildErrorContainer({
      title: "💥 沒有封魔彈藥",
      body: `你手上有 **0** 個封魔彈藥，需要 **1** 個才能投入本場。\n投入後該場${ammoEffectText()}。`,
      hint: ammoCraftHint(),
    });
  }
  if (reason === "already_used") {
    return buildErrorContainer({
      title: "💥 本場已經投過封魔彈藥",
      body: `這場魔王你已經投入過 1 個，效果生效中：${ammoEffectText()}。\n🎒 剩餘持有：**${count}** 個`,
      hint: "單場限用 1 個。已經用掉的可以回 `/裝備 分頁:合成` 再打造一個，留給下一隻魔王。",
    });
  }
  if (reason === "disabled") {
    return buildErrorContainer({
      title: "🔧 封魔彈藥未啟用",
      body: "這個伺服器目前沒有開放封魔彈藥。",
    });
  }
  return buildErrorContainer({
    title: "❌ 投入失敗",
    body: "出了點狀況，請稍後再試。",
  });
}

export function buildErrorContainer({ title, body, hint }: { title: string; body: string; hint?: string | null }) {
  const c = new ContainerBuilder()
    .setAccentColor(COLOR_ERROR)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  if (hint) c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${hint}`));
  return c;
}

// 參加獎摘要：本場有人拿到的檔位壓成一行（檔位 ×人數），檔位內容只寫最高檔那一份。
// 每檔各列一行等於把出場公告的表格再貼一次，戰報的重點是「誰打了多少」，不是獎勵表。
function participationSummary(payouts: BossPayout[]) {
  const byTier = new Map<number, { tier: ParticipationTier; count: number }>();
  for (const p of payouts) {
    if (!p.participation) continue;
    const key = p.participation.minDamage ?? 0;
    if (!byTier.has(key)) byTier.set(key, { tier: p.participation, count: 0 });
    byTier.get(key)!.count += 1;
  }
  const rows = [...byTier.values()].sort((a, b) => (b.tier.minDamage ?? 0) - (a.tier.minDamage ?? 0));
  if (!rows.length) return null;
  const top = rows[0]!.tier;
  const gains = [`${(top.coins || 0).toLocaleString()} ${COIN_EMOJI}`, `${top.xp || 0} 經驗`];
  if (top.rare > 0) gains.push(`✨ ×${top.rare}`);
  if (top.diamond > 0) gains.push(`💎 ×${top.diamond}`);
  return {
    line: `🎖️ **參加獎**（出手就有）　${rows.map(({ tier, count }) => `${tier.emoji} ${tier.name} ×${count}`).join("・")}`,
    detail: `-# 依本場傷害分檔，本場最高檔 ${top.emoji} **${top.name}**：${gains.join("・")}`,
  };
}

// 本場榮譽：尾刀 / MVP / 首刀 / 開團王 / 被龍揍王 併成一個區塊，一人一行。
// 拆成五個獨立區塊時每則都要自己的標題，戰報會被標題灌爆。
function honorLines({ guild, payouts, killed, killerUserId, killerBonus, killerRare, mvpUserId, firstStrikerUserId, firstStrikeBonus, comboMvpUserId, punchingBagUserId }: BossSettlement & { guild?: Guild | null }) {
  const lines: string[] = [];
  if (killed && killerUserId) {
    lines.push(
      `🗡️ **最後一擊**　${nameOf(guild, killerUserId)}　＋${killerBonus.toLocaleString()} ${COIN_EMOJI}・✨ ×${killerRare}`,
    );
  }
  if (mvpUserId) {
    const mvp = payouts.find((p) => p.userId === mvpUserId);
    lines.push(
      `⚔️ **MVP**　${nameOf(guild, mvpUserId)}　${(mvp?.damage || 0).toLocaleString()} 傷害（${mvp?.attacks || 0} 刀）`,
    );
  }
  if (firstStrikerUserId && firstStrikeBonus > 0) {
    lines.push(`🥇 **首刀**　${nameOf(guild, firstStrikerUserId)}　＋${firstStrikeBonus.toLocaleString()} ${COIN_EMOJI}`);
  }
  if (comboMvpUserId) lines.push(`🎯 **開團王**　${nameOf(guild, comboMvpUserId)}`);
  if (punchingBagUserId) lines.push(`🤡 **被龍揍王**　${nameOf(guild, punchingBagUserId)}`);
  return lines;
}

// Top 5 每行只留「傷害 → 分得多少 + 稀有掉落 + 公會」。
// 擊殺紅利每個人都一樣，掛在每一行只是同一句話抄五遍，改成獨立一行講一次。
// 分段血條場的「分得多少」＝各條血打爆時即時入帳的總和（已經在玩家手上了）。
function topReportLines(
  payouts: BossPayout[],
  rewarded: boolean,
  guild?: Guild | null,
) {
  return payouts.slice(0, 5).map((p, i) => {
    const who = `**#${i + 1}** ${nameOf(guild, p.userId)}　${p.damage.toLocaleString()} 傷害`;
    if (!rewarded) return who;
    const extras: string[] = [];
    const rare = (p.rareReward || 0) + (p.barRare || 0);
    if (rare) extras.push(`✨ ×${rare}`);
    if (p.diamondReward) extras.push(`💎 ×${p.diamondReward}`);
    if (p.guildClubName) extras.push(`🏰 ${p.guildClubName}`);
    const loot = (p.share || 0) + (p.barCoins || 0);
    return `${who} → ${loot.toLocaleString()} ${COIN_EMOJI}${extras.length ? `　${extras.join("・")}` : ""}`;
  });
}

function gradeLine(settlement: BossSettlement) {
  const g = settlement.grade;
  if (!g) return null;
  const progress = settlement.barMode
    ? `打爆 **${settlement.barsBroken}/${settlement.barsTotal}** 條血`
    : (settlement.killed ? "擊敗" : "未擊敗");
  return `## ${g.emoji} 討伐評價：${g.key}　${g.label}\n${progress}`;
}

export function buildSettlementContainer(settlement: BossSettlement & { guild?: Guild | null }) {
  const { bossDoc, killed, rewarded, payouts, totalDamage, totalPool, guild } = settlement;
  const container = new ContainerBuilder().setAccentColor(killed ? COLOR_VICTORY : COLOR_EXPIRED);

  const grade = gradeLine(settlement);
  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        (killed
          ? `# 🏆 ${bossDoc.emoji} ${bossDoc.name} 已被擊敗！`
          : `# ⏳ ${bossDoc.emoji} ${bossDoc.name} 逃離了戰場`)
          + (grade ? `\n${grade}` : ""),
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**戰況**　總傷害 **${totalDamage.toLocaleString()}**　參戰 **${payouts.length}** 人　`
          + (totalPool > 0
            ? `${settlement.barMode ? "血條獎勵已發" : "獎勵池"} **${totalPool.toLocaleString()}** ${COIN_EMOJI}`
            : "獎勵池 —（未擊敗）"),
      ),
    );

  const honors = honorLines(settlement);
  if (honors.length) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**🏅 本場榮譽**\n${honors.join("\n")}`),
      );
  }

  const top = topReportLines(payouts, rewarded, guild);
  if (top.length) {
    const note = killed
      ? ""
      : rewarded
        ? `（排名掉落依打爆比例 ×${Math.round(settlement.clearRatio * 100)}%）`
        : "（未擊敗，只有參加獎）";
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**📊 Top 5 戰報**${note}\n${top.join("\n")}`),
      );
  }

  const participation = participationSummary(payouts);
  const killBonus = killed ? (boss?.rewards?.killBonus ?? 0) : 0;
  const killXpBonus = killed ? (boss?.rewards?.killXpBonus ?? 0) : 0;
  if (participation || killBonus > 0 || killXpBonus > 0) {
    const lines: string[] = [];
    if (participation) lines.push(participation.line, participation.detail);
    if (killBonus > 0 || killXpBonus > 0) {
      const gains: string[] = [];
      if (killBonus > 0) gains.push(`＋${killBonus.toLocaleString()} ${COIN_EMOJI}`);
      if (killXpBonus > 0) gains.push(`＋${killXpBonus} 經驗`);
      lines.push(`✨ **擊殺加碼**（全體參戰者）　${gains.join("・")}`);
    }
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join("\n")));
  }

  // 公會傷害榜 + 公庫入帳（Module B/C 連動結果）
  const gAgg = (settlement.guildAggregates || []).filter((g) => g.damage > 0);
  if (gAgg.length > 0) {
    const medals = ["🥇", "🥈", "🥉"];
    const top3 = gAgg.slice(0, 3);
    const lines = top3.map((g, i) => {
      const treasury = g.treasuryAdded > 0
        ? `　→ 公庫 ＋${g.treasuryAdded.toLocaleString()} ${COIN_EMOJI}${g.treasuryLocked > 0 ? `（含鎖定 ${g.treasuryLocked.toLocaleString()}）` : ""}`
        : "";
      return `${medals[i]} **${g.name}** Lv.${g.level}　${g.damage.toLocaleString()} 傷害（${g.contributors} 人）${treasury}`;
    });
    const lockHours = settlement.guildSync?.treasuryLockHours || 0;
    if (lockHours > 0 && top3.some((g) => g.treasuryLocked > 0)) {
      lines.push(`-# 鎖定金（擊殺者 / MVP 分潤）${lockHours} 小時後解鎖到可分配餘額`);
    }
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**🏰 公會戰績**\n${lines.join("\n")}`),
      );
  }

  if (!killed) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        rewarded
          ? "-# 💨 沒能在時限內擊敗牠——已打爆的血條獎勵都拿到了，但擊殺紅利、尾刀、首刀與稱號只有打死才有。下次再多打爆幾條！"
          : "-# 💨 一條血都沒打爆就讓牠逃了——只剩參加獎。下次集中火力，至少先打爆第一條血！",
      ),
    );
  }
  return container;
}

function sourceLabel(source: string | undefined): string {
  const labels = boss?.sourceLabels as Record<string, string | undefined>;
  return (source ? labels?.[source] : null) || labels?.manual || "魔王戰";
}

function fightResultMark(r: { killed?: boolean; bars_total?: number | null; bars_broken?: number | null }): string {
  if (r.killed) return "🏆";
  if ((r.bars_total || 1) > 1) return `💨 ${r.bars_broken || 0}/${r.bars_total}`;
  return "💨";
}

// /魔王 戰績：最近 N 場的個人輸出。查詢類 → 呼叫端用 ephemeral。
type PlayerSummary = Awaited<ReturnType<typeof import("./bossPlayerStats").playerSummary>>;

export function buildPlayerStatsContainer({ displayName, summary }: { displayName: string; summary: PlayerSummary | null | undefined }) {
  if (!summary?.rows?.length) {
    return buildErrorContainer({
      title: "📭 還沒有魔王戰績",
      body: `${displayName} 還沒參加過任何一場魔王戰（或紀錄已超過保留期限）。`,
      hint: "下次魔王出現時 /魔王 攻擊 打一刀，結算後就會出現在這裡。",
    });
  }
  const { rows, avgDamage, perSlot, best, attendance, windowFights } = summary;
  const head = [
    `平均每場 **${Math.round(avgDamage ?? 0).toLocaleString()}** 傷害・每刀平均 **${Math.round(perSlot ?? 0).toLocaleString()}**`,
    `最佳單場 **${(best?.damage ?? 0).toLocaleString()}**（<t:${Math.floor((best?.fight_started_at ?? 0) / 1000)}:d> ${sourceLabel(best?.spawn_source)}）`,
  ];
  if (attendance != null) {
    head.push(`出席：近 ${windowFights} 場來了 **${Math.round(attendance * (windowFights ?? 0))}** 場`);
  }
  const lines = rows.map((r) =>
    `<t:${Math.floor(r.fight_started_at / 1000)}:d> ${sourceLabel(r.spawn_source)}　`
      + `**${(r.damage || 0).toLocaleString()}** 傷害（${r.hits || 0}/${r.attack_limit || 0} 刀`
      + `${r.counters ? `・被反擊 ${r.counters}` : ""}）　${fightResultMark(r)}`,
  );
  return new ContainerBuilder()
    .setAccentColor(COLOR_NORMAL)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# 📜 ${displayName} 的魔王戰績`))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**近況**\n${head.join("\n")}`))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**最近 ${rows.length} 場**\n${lines.join("\n")}`))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      "-# 每刀平均＝本場傷害 ÷ 可出刀數。下一場魔王的血量會依大家的近期平均輸出來定。",
    ));
}

// 難度比例為什麼變：上一場打死時還剩多少戰力 / 逃走 → 這次調了多少，以及距離上限還有多遠。
function scopeLabel(fc: NonNullable<Forecast>) {
  if (fc.scope === "same_day") return `同類型・只看${fc.dayType === "weekend" ? "週末" : "平日"}場`;
  if (fc.scope === "same") return "同類型・平日週末混看";
  return "混合所有類型";
}

function difficultyLine(adj: NonNullable<NonNullable<ScaledHp>["adjust"]>) {
  const pct = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;
  const targetPct = Math.round((adj.lastTarget ?? boss?.adaptiveHp?.targetEffortRatio ?? 0.85) * 100);
  let why;
  if (adj.lastStatus == null) why = "還沒有同類型的上一場";
  else if (adj.lastStatus === "expired") {
    why = adj.limit
      ? `上一場被牠逃了（打掉 ${Math.round(adj.limit.cleared * 100)}%）→ 極限約 ×${adj.limit.ratio.toFixed(2)}，退到 ${Math.round((boss?.adaptiveHp?.limitSafety ?? 0.92) * 100)}%`
      : "上一場被牠逃了";
  }
  else if (adj.lastEffort != null && adj.lastRawEffort != null) {
    why = `上一場 ${adj.lastAttendees} 人就打死（只算出手者耗掉 ${Math.round(adj.lastRawEffort * 100)}%）・`
      + `算進來不及出手的常客約 ${adj.lastAbsentPlayers.toFixed(1)} 人份 → 實際耗掉 ${Math.round(adj.lastEffort * 100)}% 戰力（目標 ${targetPct}%）`;
  } else if (adj.lastEffort != null) {
    why = `上一場打死時只耗掉 ${Math.round(adj.lastEffort * 100)}% 戰力（刀數＋體力・目標 ${targetPct}%）`;
  } else if (adj.lastKillRatio != null) {
    why = `上一場用 ${Math.round(adj.lastKillRatio * 100)}% 時間打死（舊場次無戰力紀錄・目標 ${targetPct}%）`;
  } else why = "上一場沒有時限";
  if (adj.lastStatus === "defeated") {
    if (adj.probing) why += "・還沒遇過打不動的場，持續慢慢加碼找極限";
    else if (adj.limit) {
      why += adj.nearLimit
        ? `・已到極限 ×${adj.limit.ratio.toFixed(2)} 的 ${Math.round((boss?.adaptiveHp?.limitSafety ?? 0.92) * 100)}%`
        : `・往極限 ×${adj.limit.ratio.toFixed(2)} 靠近中`;
    }
  }
  return `-# 📐 ${why} → 難度比例 ${pct(adj.change)}（目前 ×${adj.ratio.toFixed(2)}，範圍 ×${adj.lo.toFixed(2)}～×${adj.hi.toFixed(2)}）`;
}

function killTimeText(ms: number | undefined): string {
  if (ms == null) return "";
  const sec = Math.max(1, Math.round(ms / 1000));
  if (sec < 60) return ` ${sec} 秒打死`;
  return ` ${Math.floor(sec / 60)} 分${sec % 60 ? ` ${sec % 60} 秒` : "鐘"}打死`;
}

// /bossstats：下一場怎麼估出來的 + 近期場次。管理員用，ephemeral。
export function buildBossStatsReportContainer({
  guild,
  source,
  scaled,
  forecast,
  fights,
  killMs,
}: {
  guild?: Guild | null;
  source?: string;
  scaled?: ScaledHp | null;
  forecast?: Forecast | null;
  fights?: RecentFight[] | null;
  /** boss_id → 開打到打死的毫秒數 */
  killMs?: Map<string, number>;
}) {
  const container = new ContainerBuilder()
    .setAccentColor(COLOR_AMMO)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# 📈 魔王血量報表 — ${sourceLabel(source)}`))
    .addSeparatorComponents(new SeparatorBuilder());

  const sc = (scaled?.scaling || {}) as { mode?: string; hp_ratio?: number };
  const modeText: Record<string, string> = {
    player_forecast: "個人戰績預估",
    adaptive: "全場每刀平均（個人戰績還不夠）",
  };
  const modeLabel =
    (sc.mode ? modeText[sc.mode] : null) || "舊公式（人數 × 戰力，戰績還不夠）";
  const head = [
    `下一場血量：**${(scaled?.finalHp || 0).toLocaleString()}**（${modeLabel}）`,
  ];
  if (forecast) {
    head.push(
      `預期全場輸出 **${Math.round(forecast.expected).toLocaleString()}**`
        + `＝常客 ${Math.round(forecast.regulars).toLocaleString()}＋新面孔 ${Math.round(forecast.newcomer).toLocaleString()}`,
      `難度比例 ×${sc.hp_ratio ?? "—"}・每人 ${forecast.hitsPerPlayer} 刀・`
        + `樣本 ${forecast.fights} 場（${scopeLabel(forecast)}）`,
    );
  } else {
    head.push(`-# 近期戰績不足 ${boss?.adaptiveHp?.minFights ?? 3} 場，還不能用個人平均預估。`);
  }
  const adj = scaled?.adjust;
  if (adj) head.push(difficultyLine(adj));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**🔮 下一場預估**\n${head.join("\n")}`));

  if (forecast?.players?.length) {
    const lines = forecast.players.slice(0, 10).map((p, i) =>
      `**#${i + 1}** ${nameOf(guild, p.userId)}　出席 ${Math.round(p.attendance * 100)}%・`
        + `每刀 ${Math.round(p.perSlot).toLocaleString()} → 預估 **${Math.round(p.expected).toLocaleString()}**`,
    );
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**👥 預估貢獻前 10 名**\n${lines.join("\n")}`));
  }

  if (fights?.length) {
    const lines = fights.slice(0, 5).map((f) =>
      `<t:${Math.floor(f.fight_started_at / 1000)}:d> ${sourceLabel(f.spawn_source)}　`
        + `血 ${(f.max_hp || 0).toLocaleString()}・打 ${(f.total_damage || 0).toLocaleString()}`
        + `（${f.max_hp ? Math.round((f.total_damage || 0) / f.max_hp * 100) : 0}%）・${f.participants || 0} 人`
        + `${typeof f.effort_ratio === "number" ? `・耗戰力 ${Math.round(f.effort_ratio * 100)}%` : ""}　${fightResultMark(f)}${killTimeText(killMs?.get(f.boss_id))}`,
    );
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**🗂️ 近期場次**\n${lines.join("\n")}`));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
    "-# 預估方式：每位常客「出席率 × 近 5 場每刀平均（越近越重）× 本場刀數」加總，再加新面孔估計、乘難度比例。魔王太早倒而沒砍出去的刀，會依當時剩餘體力補算進每刀平均。"
    + "耗戰力＝魔王倒下時全場已經用掉的刀數比例（刀數與體力取少的那個當分母），只算有出手的人；調難度時會再把來不及出手的常客依出席率算進分母（魔王越早倒算越多），剩越多下一場就調得越硬。參數在 boss.json 的自適應血量區塊。",
  ));
  return container;
}

function energyBar(current: number, max: number, len = 16): string {
  const ratio = max > 0 ? Math.max(0, Math.min(1, current / max)) : 0;
  const filled = Math.round(ratio * len);
  return "🟪".repeat(filled) + "⬜".repeat(len - filled);
}

// 召喚條件不只有能量條：人數不夠 / 本週場次用完 / 冷卻中 / 場上已有魔王都會卡住。
// 每個條件都要各自寫出「達成沒、目前多少、還差多少」，否則玩家只看到能量條不動就以為壞了。
function summonConditionLines(p: SummonProgress): string[] {
  const lines: string[] = [];
  const energyLeft = Math.max(0, p.threshold - p.energy);
  lines.push(
    energyLeft > 0
      ? `⏳ 討伐能量　**${p.energy.toLocaleString()} / ${p.threshold.toLocaleString()}**（還差 **${energyLeft.toLocaleString()}**）`
      : `✅ 討伐能量　**${p.threshold.toLocaleString()} / ${p.threshold.toLocaleString()}**（已集滿）`,
  );
  if (p.minContributors > 0) {
    const short = Math.max(0, p.minContributors - p.contributorCount);
    const who = p.requiresMiniBoss ? "位夠格的冒險者" : "位不同的冒險者";
    lines.push(
      short > 0
        ? `⏳ 討伐人數　**${p.contributorCount} / ${p.minContributors}** 人（還差 **${short}** ${who}）`
        : `✅ 討伐人數　**${p.contributorCount} / ${p.minContributors}** 人（已達標）`,
    );
    if (p.requiresMiniBoss) {
      lines.push(
        p.contributorMinClears > 0
          ? `-# 　　夠格條件：打贏一隻 mini-BOSS，或本輪累積通關 ${p.contributorMinClears} 次（任一達成）`
          : "-# 　　夠格條件：打贏一隻 mini-BOSS",
      );
    }
  }
  const weekLeft = Math.max(0, p.maxPerWeek - p.summonedThisWeek);
  lines.push(
    weekLeft > 0
      ? `✅ 本週場次　已召喚 **${p.summonedThisWeek} / ${p.maxPerWeek}** 場（還可召喚 **${weekLeft}** 場）`
      : `🈵 本週場次　已召喚 **${p.summonedThisWeek} / ${p.maxPerWeek}** 場（本週用完，下週重置）`,
  );
  if (p.cooldownMinutes > 0) {
    lines.push(
      p.cooldownUntil
        ? `⏳ 討伐冷卻　<t:${Math.floor(p.cooldownUntil / 1000)}:R> 解除（避免魔王連續出場）`
        : "✅ 討伐冷卻　已結束",
    );
  }
  if (p.pendingSpawnAt) {
    lines.push(`🔮 場上狀態　已預約一隻魔王，<t:${Math.floor(p.pendingSpawnAt / 1000)}:R> 現身`);
  } else {
    lines.push(
      p.activeBoss
        ? `⏳ 場上狀態　**${p.activeBoss.emoji} ${p.activeBoss.name}** 還在場上（先打倒牠）`
        : "✅ 場上狀態　目前沒有魔王在場",
    );
  }
  return lines;
}

// 「還差多少」換算成實際要打幾場，讓卡在中間的進度看得出來還有多遠、不是壞掉。
function energyEtaLine(p: SummonProgress): string | null {
  const left = Math.max(0, p.threshold - p.energy);
  if (left <= 0) return null;
  // 現有貢獻者的額度加起來已經補不完剩下的能量 → 再多打幾場也不會動，缺的是新的人。
  if (p.perContributorCap > 0 && p.contributorHeadroom < left) {
    const newcomers = Math.ceil((left - p.contributorHeadroom) / p.perContributorCap);
    return `-# 🚫 還差 **${left.toLocaleString()}** 能量，但目前 **${p.energyContributorCount}** 位貢獻者的額度只剩 **${p.contributorHeadroom.toLocaleString()}**`
      + `（其中 **${p.cappedContributors}** 位已達每人上限 ${p.perContributorCap}）`
      + `——至少要再 **${newcomers}** 位還沒貢獻過的冒險者一起打地下城，能量條才會繼續動。`;
  }
  const parts: string[] = [];
  if (p.energyPerClear > 0) parts.push(`**${Math.ceil(left / p.energyPerClear)}** 場地下城通關`);
  if (p.energyPerMiniBoss > 0) parts.push(`**${Math.ceil(left / p.energyPerMiniBoss)}** 隻 mini-BOSS`);
  if (!parts.length) return null;
  return `-# 📐 還差 **${left.toLocaleString()}** 能量 ≈ 全社群再打 ${parts.join("，或 ")}。`;
}

function myProgressLines(p: SummonProgress): string[] {
  const lines: string[] = [];
  if (p.requiresMiniBoss && p.minContributors > 0) {
    const clearsText = p.contributorMinClears > 0
      ? `・通關 **${p.myClears} / ${p.contributorMinClears}** 次`
      : "";
    lines.push(
      p.meQualified
        ? `✅ 討伐資格　你算在討伐人數裡（mini-BOSS **${p.myMiniBossKills}** 隻${clearsText}）`
        : `⏳ 討伐資格　mini-BOSS **${p.myMiniBossKills}** 隻${clearsText}——`
          + (p.contributorMinClears > 0
            ? `打贏一隻 mini-BOSS 或通關滿 ${p.contributorMinClears} 次，任一達成就算你一位`
            : "打贏一隻 mini-BOSS 才算你一位"),
    );
  }
  if (p.perContributorCap > 0) {
    const capped = p.myEnergy >= p.perContributorCap;
    lines.push(
      capped
        ? `🚫 本輪貢獻　**${p.myEnergy} / ${p.perContributorCap}**（已達上限，剩下的能量要靠其他人補）`
        : `🎯 本輪貢獻　**${p.myEnergy} / ${p.perContributorCap}**（每人有上限，一個人灌不滿整條）`,
    );
  }
  lines.push(
    `⚔️ 攻擊庫存　**${p.myCharges} / ${p.chargeCap}**`
      + (p.myCharges >= p.chargeCap ? "（已滿）" : ""),
  );
  return lines;
}

// 已預約出沒的召喚場：能量條會歸零，這裡要把「魔王什麼時候來」講清楚，
// 否則玩家看到條子被清空會以為召喚失敗。
function pendingSpawnLines(p: SummonProgress): string[] {
  const sec = Math.floor(p.pendingSpawnAt / 1000);
  const lines = [
    "**🔮 魔王已被喚醒！**",
    `🕘 出沒時間　<t:${sec}:t>（<t:${sec}:R>）`,
  ];
  if (p.preNoticeMinutes > 0) {
    lines.push(`-# 出沒前 ${p.preNoticeMinutes} 分鐘會在通知頻道再提醒一次，先把體力補滿、武器修好。`);
  }
  if (p.spawnWindowLabel) {
    lines.push(`-# 召喚出來的魔王固定在台灣時間 ${p.spawnWindowLabel} 之間隨機出沒。`);
  }
  return lines;
}

export function buildSummonProgressContainer(p: SummonProgress) {
  const full = p.energy >= p.threshold;
  const container = new ContainerBuilder().setAccentColor(full ? COLOR_VICTORY : 0x9b59b6);
  container
    .addTextDisplayComponents(new TextDisplayBuilder().setContent("# 🔮 魔王討伐能量"))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${energyBar(p.energy, p.threshold)}\n**${p.energy.toLocaleString()} / ${p.threshold.toLocaleString()}**`,
      ),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**📋 召喚條件**（全部達成才會自動召喚）\n${summonConditionLines(p).join("\n")}`,
      ),
    );

  const eta = energyEtaLine(p);
  if (eta) container.addTextDisplayComponents(new TextDisplayBuilder().setContent(eta));

  if (p.pendingSpawnAt) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(pendingSpawnLines(p).join("\n")));
  }

  container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**🙋 你的進度**\n${myProgressLines(p).join("\n")}`
          + "\n-# 攻擊庫存打地下城累積，任何一場魔王（含週六固定場）都能多打這麼多刀。",
      ),
    );

  container.addSeparatorComponents(new SeparatorBuilder());

  if (p.pendingSpawnAt) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# ⏳ 等牠現身就用 /魔王 攻擊 出手，庫存會自動用在超過基礎次數的攻擊上。",
      ),
    );
  } else if (p.activeBoss) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ⚔️ **${p.activeBoss.emoji} ${p.activeBoss.name}** 正在場上！用 /魔王 攻擊 出手，庫存會自動用在超過基礎次數的攻擊上。`,
      ),
    );
  } else if (p.cooldownUntil) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 🧊 魔王剛離場，討伐冷卻中——<t:${Math.floor(p.cooldownUntil / 1000)}:R> 後才會再召喚（避免連續出場）。`,
      ),
    );
  } else if (full && p.summonedThisWeek >= p.maxPerWeek) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 🈵 能量已滿，但本週召喚次數已用完——下週能量會再度喚醒魔王。",
      ),
    );
  } else if (full && p.minContributors > 0 && p.contributorCount < p.minContributors) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ⏸️ 能量已滿，但討伐人數還不夠（${p.contributorCount} / ${p.minContributors}）——能量會掛著等，不會歸零。`
          + (p.requiresMiniBoss && p.contributorMinClears > 0
            ? `找人一起打 mini-BOSS，或讓更多人把本輪通關數刷到 ${p.contributorMinClears} 次！`
            : "找人一起打地下城！"),
      ),
    );
  } else if (full) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        p.spawnWindowLabel
          ? `-# ✅ 條件全部達成，魔王馬上會被預約到今晚 ${p.spawnWindowLabel} 之間的隨機時刻登場！`
          : "-# ✅ 條件全部達成，魔王最慢一分鐘內就會登場！",
      ),
    );
  } else {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 多去 /地下城 探索、擊敗 mini-BOSS 累積能量；能量會一直累積不歸零，集滿就會自動召喚一隻額外魔王"
          + (p.spawnWindowLabel ? `（出沒時間隨機落在台灣時間 ${p.spawnWindowLabel}）。` : "。"),
      ),
    );
  }
  return container;
}
