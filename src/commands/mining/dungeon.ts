import {
  SlashCommandBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
  InteractionContextType,
  ActionRowBuilder,
  SectionBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from "discord.js";

import { mining, dungeon } from "../../config";
import { isGameRoom } from "../../features/gameRoom/service";
import dungeonService = require("../../features/mining/dungeonService");
import floorService = require("../../features/dungeon/floorService");
import diamondAnnouncer = require("../../features/mining/diamondAnnouncer");
import applyQuestHooks = require("../../features/quests/applyQuestHooks");
import dungeonQuestHooks = require("../../features/quests/dungeonQuestHooks");
import reminder = require("../../features/notify/cooldownReminderService");
import { buildOverflowConfirmView } from "../../features/mining/overflowConfirm";
import { COIN_EMOJI } from "../../constants/coin";
import gameTitleService = require("../../features/gameTitles/gameTitleService");
import {
  weaponLabel,
  weaponDurabilityWarnLine,
  shieldLabel,
  shieldDurabilityWarnLine,
  warnThresholds,
  potionTierLabel,
} from "../../features/dungeon/equipDurabilityView";
import { displayNameOf } from "../../utils/memberRoles";
import { oreLabel } from "../../features/mining/oreLabel";
import type { FloorDef } from "../../features/dungeon/floorService";
import type { StaminaTier } from "../../features/mining/dungeonService";

/**
 * 戰鬥結果面板吃的結果：/地下城 走 enterDungeon、「突襲」按鈕走 enterDungeonHp，
 * 兩支的成功回傳欄位不同，面板都要吃得下。
 */
type DungeonResult = {
  ok: true;
  // 兩支 service 的 monster 形狀略有出入（一支的 id 是選填），面板只讀名稱與數值
  monster?: {
    id?: string;
    name?: string;
    emoji?: string;
    hp?: number;
    atk?: number;
  };
} & Omit<
  Partial<Extract<Awaited<ReturnType<typeof dungeonService.enterDungeon>>, { ok: true }>>,
  "monster"
> &
  Omit<
    Partial<Extract<Awaited<ReturnType<typeof dungeonService.enterDungeonHp>>, { ok: true }>>,
    "monster"
  >;

// config 的查表物件在 JSON 推論下是逐鍵的字面值型別，但這些 key 來自玩家裝備欄位，
// 所以查表時統一當 Record 看（不放寬 config 自己的型別）。
const weaponDefs = (dungeon?.weapons || {}) as Record<
  string,
  Partial<NonNullable<typeof dungeon.weapons>[keyof NonNullable<typeof dungeon.weapons>]>
>;
const shieldDefs = (dungeon?.shields || {}) as Record<
  string,
  Partial<NonNullable<typeof dungeon.shields>[keyof NonNullable<typeof dungeon.shields>]>
>;

/** applyStaminaNotifyPre 回傳的體力提醒狀態 */
type StaminaNotifyInfo = Awaited<ReturnType<typeof applyStaminaNotifyPre>>;
/** floorService.listFloors 的單筆樓層狀態 */
type FloorState = ReturnType<typeof floorService.listFloors>[number];
/** mini-BOSS 的設定（名稱／emoji 由 config 給） */
type MiniBossLike = Extract<
  ReturnType<typeof floorService.miniBossUnlockState>,
  { unlocked: true }
>["miniBoss"];

/** dungeonService.getDungeonStatus 的回傳 */
type DungeonStatus = Awaited<ReturnType<typeof dungeonService.getDungeonStatus>>;
import type { BibiCommand, CommandEntryInteraction } from "../../types/command";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ChatInputCommandInteraction, Client } from "discord.js";
import { commandChannelLinkId, guildChannelId } from "../../features/guildSettings/service";
import { RAID_SETTINGS_PREFIX, potionSettingsButton } from "../../features/dungeon/potionSettings";
import { isTownLive } from "../../features/town/access";
import logger = require("../../utils/logger");

const DRAGON_HEIR_THRESHOLD = gameTitleService.def("dragon_heir")?.req?.bossKills ?? 10;

const CONTINUE_PREFIX = "dungeon_continue_";
const DUNGEON_OVERFLOW_CONFIRM_PREFIX = "dungeon_overflow_confirm_";
const DUNGEON_OVERFLOW_CANCEL_PREFIX = "dungeon_overflow_cancel_";

// Phase H+ 新面板 button prefix
const RAID_PANEL_PREFIX = "raid_panel_";       // 重整面板：raid_panel_<ownerId>
const RAID_ENTER_PREFIX = "raid_enter_";       // 進入戰鬥：raid_enter_<ownerId>_<theme>_<floor>
const RAID_LOG_PREFIX = "raid_log_";           // 看日誌：raid_log_<ownerId>_<runId>
const RAID_HEAL_PREFIX = "raid_heal_";         // 補血：raid_heal_<ownerId>_<tier>
const RAID_AGAIN_PREFIX = "raid_again_";       // 再戰：raid_again_<ownerId>_<theme>_<floor>
const RAID_FORCE_PREFIX = "raid_force_";       // 強制進場（低 HP 確認後）：raid_force_<ownerId>_<theme>_<floor>
const RAID_BOSS_PREFIX = "raid_boss_";         // 挑戰 mini-BOSS：raid_boss_<ownerId>_<theme>
const RAID_PREP_PREFIX = "raid_prep_";         // BOSS 出戰準備面板：raid_prep_<ownerId>_<theme>
const RAID_CHOICE_PREFIX = "raid_choice_";     // 選擇事件：raid_choice_<ownerId>_<optIdx>_<eventId>
const RAID_STAMINA_PICK_PREFIX = "raid_stamina_pick_"; // 體力耗盡時先選要喝哪個大小：raid_stamina_pick_<ownerId>
const RAID_USE_STAMINA_PREFIX = "raid_use_stamina_"; // 喝體力藥水：raid_use_stamina_<ownerId>_<tier?>（tier ∈ small/medium/large；缺省用最大）
const RAID_PREF_TOGGLE_PREFIX = "raid_pref_toggle_"; // SelectMenu：自動生命藥水開關
const RAID_PREF_TIER_PREFIX = "raid_pref_tier_";     // SelectMenu：生命藥水用哪瓶偏好
const RAID_PREF_STAMINA_TOGGLE_PREFIX = "raid_pref_sta_toggle_"; // SelectMenu：自動體力藥水開關
const RAID_PREF_STAMINA_TIER_PREFIX = "raid_pref_sta_tier_";     // SelectMenu：體力藥水用哪瓶偏好

const MAX_LABEL_LEN = 80;

// 武器快壞 / 已斷時的捷徑：Discord 按鈕無法直接觸發 slash command，
// 改用連結按鈕把玩家導到可用 /合成 的挖礦頻道。無 guild / 頻道則回 null。
function craftLinkButton(guildId: string | null, label = "🛠️ 去合成新武器") {
  const channelId = commandChannelLinkId(guildId, "mining");
  if (!guildId || !channelId) return null;
  return new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setLabel(label)
    .setURL(`https://discord.com/channels/${guildId}/${channelId}`);
}

async function dmWeaponLowDurability(
  interaction: CommandEntryInteraction,
  weaponKey: string,
  durabilityAfter: number,
  level: "critical" | "low",
) {
  const def = weaponDefs[weaponKey] || {};
  const critical = level === "critical";
  const label = `${def.emoji || ""} ${def.name || weaponKey}`.trim();
  const container = new ContainerBuilder()
    .setAccentColor(critical ? 0xed4245 : 0xfaa61a)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        critical ? "### 🚨 武器快斷了！" : "### ⚠️ 武器耐久偏低"
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        critical
          ? `你的 **${label}** 只剩 **${durabilityAfter}** 次耐久，下一次戰鬥就會斷！`
          : `你的 **${label}** 耐久剩 **${durabilityAfter}** 次，差不多該準備了。`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 趁還沒斷，到 `/合成` 再做一把、或到 `/裝備` 用礦石修復耐久。"
      )
    );
  const channelId = commandChannelLinkId(interaction.guildId, "mining");
  if (interaction.guildId && channelId) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel("前往頻道補救")
          .setURL(`https://discord.com/channels/${interaction.guildId}/${channelId}`)
      )
    );
  }
  await interaction.user.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
  });
}

function appendCombatExtras(
  container: ContainerBuilder,
  result: DungeonResult,
  interaction: CommandEntryInteraction,
) {
  if (result.usingFist) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 👊 你空手搏鬥，勝率極低！用 /合成 打一把劍（🗡️ 鐵劍只要鐵礦 ×20）大幅提升戰鬥力。",
      ),
    );
  }
  if (result.weaponBroke) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 你的 ${weaponLabel(result.weaponBefore)} 耐久耗盡，已退回赤手空拳，記得再 /合成 一把劍。`,
      ),
    );
  } else if (result.weaponDurabilityAfter != null) {
    const after = result.weaponDurabilityAfter;
    const weaponBefore = result.weaponBefore ?? "";
    const label = weaponLabel(weaponBefore);
    const line =
      weaponDurabilityWarnLine(weaponBefore, after) ||
      `**武器耐久**\n${label} 剩 ${after} 次`;
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(line));
    if (result.weaponDurabilityWarnCrossed && interaction) {
      dmWeaponLowDurability(
        interaction,
        weaponBefore,
        after,
        result.weaponDurabilityWarnCrossed,
      ).catch(() => {});
    }
  }

  // 武器已斷 / 耐久偏低 → 附一顆「去合成」捷徑按鈕，玩家不用自己找頻道。
  const weaponNeedsCraft =
    result.weaponBroke ||
    (result.weaponDurabilityAfter != null &&
      result.weaponDurabilityAfter <= warnThresholds().low);
  if (weaponNeedsCraft && interaction) {
    const btn = craftLinkButton(interaction.guildId);
    if (btn) container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(btn));
  }

  if (result.encounter) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**${result.encounter.emoji} 突發事件：${result.encounter.name}**\n${result.encounter.body}`,
        ),
      );
  }
}

async function applyStaminaNotifyPre(
  client: Client,
  interaction: CommandEntryInteraction,
  container: ContainerBuilder,
) {
  try {
    const fullAt = await dungeonService
      .staminaFullAt(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        member: interaction.member,
      })
      .catch(() => 0);

    const state = await reminder
      .getState(client, {
        userId: interaction.user.id,
        guildId: interaction.guildId as string,
        type: "dungeon",
      })
      .catch(() => null);

    if (!state?.enabled && fullAt > Date.now()) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "-# 🔔 想在體力補滿時收到提醒？用 `/設定 通知` 開啟地下城體力通知。"
        )
      );
    }
    return { fullAt, subscribed: !!state?.enabled };
  } catch (_) {
    return { fullAt: 0, subscribed: false };
  }
}

async function applyStaminaNotifyPost(
  client: Client,
  interaction: CommandEntryInteraction,
  notifyInfo: StaminaNotifyInfo | null,
) {
  if (!notifyInfo?.subscribed) return;
  await reminder
    .refreshIfEnabled(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      type: "dungeon",
      readyAt: notifyInfo.fullAt,
    })
    .catch(() => {});
}

function runPostTasks(
  client: Client,
  interaction: CommandEntryInteraction,
  result: DungeonResult,
  notifyInfo: StaminaNotifyInfo | null,
) {
  (async () => {
    try {
      await applyQuestHooks(
        client,
        {
          interaction,
          user: interaction.user,
          userId: interaction.user.id,
          guildId: interaction.guildId as string,
          member: interaction.member,
          username: interaction.user.username,
        },
        dungeonQuestHooks(result),
      );
      await applyStaminaNotifyPost(client, interaction, notifyInfo);
    } catch (e) {
      logger.warn(`/地下城 事後補登失敗：${errMessage(e) || e}`);
    }
  })();
}

function buildContinueRow(ownerId: string, name: string) {
  let label = name ? `🔄 繼續探索・${name}` : "🔄 繼續探索";
  if (label.length > MAX_LABEL_LEN) label = label.slice(0, MAX_LABEL_LEN);
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${CONTINUE_PREFIX}${ownerId}`)
      .setLabel(label)
      .setStyle(ButtonStyle.Primary)
  );
}

function parseContinueId(customId: string) {
  if (!customId || !customId.startsWith(CONTINUE_PREFIX)) return null;
  const ownerId = customId.slice(CONTINUE_PREFIX.length);
  return ownerId ? { ownerId } : null;
}

// ────────────────────────────────────────────────────────────────────────────
// Phase H+ 入口面板 / 戰鬥結算 builders
// ────────────────────────────────────────────────────────────────────────────

function themeLabel(t: { emoji?: string; name?: string; id?: string }) {
  return `${t.emoji || ""} ${t.name}`.trim();
}
function hpBar(cur: number, max: number, width = 10) {
  const pct = Math.max(0, Math.min(1, cur / max));
  const filled = Math.round(pct * width);
  return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

function statusLines(status: DungeonStatus) {
  const lines: string[] = [];
  lines.push(`❤️ HP：**${status.hp} / ${status.hpMax}** \`${hpBar(status.hp, status.hpMax)}\``);
  lines.push(`🔋 體力：**${status.stamina} / ${status.staminaMax}**`);
  const w = weaponDefs[status.weapon] || {};
  const weaponLine =
    `${weaponLabel(status.weapon)} ・ ATK ${w.atk || 0} ・ DEF ${w.def || 0}` +
    (status.weaponDurability != null ? ` ・ 耐久 ${status.weaponDurability}/${status.weaponMaxDurability || w.durability || "?"}` : "");
  lines.push(`🗡️ 武器：${weaponLine}`);
  if (status.shield) {
    const sd = shieldDefs[status.shield] || {};
    lines.push(
      `🛡️ 盾：${shieldLabel(status.shield)} ・ DEF ${sd.def || 0} ・ 格擋 ${Math.round((sd.blockRate || 0) * 100)}%` +
        ` ・ 耐久 ${status.shieldDurability}/${status.shieldMaxDurability || sd.durability || "?"}`,
    );
  }
  if (typeof status.weaponDurability === "number") {
    const warnLine = weaponDurabilityWarnLine(status.weapon, status.weaponDurability);
    if (warnLine) lines.push(warnLine);
  }
  if (status.shield && typeof status.shieldDurability === "number") {
    const warnLine = shieldDurabilityWarnLine(status.shield, status.shieldDurability);
    if (warnLine) lines.push(warnLine);
  }
  if (status.hpCritical) {
    lines.push("-# 💔 重傷狀態：ATK ×0.8、暴擊率 ×0.5（HP 回到 20% 即解除）");
  } else if (status.hpLow) {
    lines.push("-# ⚠️ HP 偏低，建議補血或先休息再戰。");
  }
  if (status.weapon === "fist") {
    lines.push("-# 👊 你還沒武器！先 /挖礦 累積鐵礦，再到 /合成 打一把 🗡️ 鐵劍（ATK +25 / DEF +5）。");
  }
  if (!status.shield) {
    lines.push("-# 🛡️ 還沒盾？Lv.5 起可到 /合成 打一面 🪨 鐵盾（DEF +10、格擋 25%）。");
  }
  return lines;
}

function buildFloorActionRow(
  ownerId: string,
  floorStates: FloorState[],
  themeId = "mine",
  disabledAll = false,
) {
  const row = new ActionRowBuilder<ButtonBuilder>();
  for (const fs of floorStates) {
    // unknown_floor / theme_locked 這兩支沒有 floor，照原本的寫法直接跳過
    const f = "floor" in fs ? fs.floor : null;
    if (!f) continue;
    let label = `${f.emoji || ""} ${f.floor}F`;
    if (label.length > 80) label = label.slice(0, 80);
    const btn = new ButtonBuilder()
      .setCustomId(`${RAID_ENTER_PREFIX}${ownerId}_${themeId}_${f.floor}`)
      .setLabel(label)
      .setStyle(fs.unlocked && !disabledAll ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(!fs.unlocked || disabledAll);
    if (!fs.unlocked) btn.setEmoji("🔒");
    else if (disabledAll) btn.setEmoji("⚔️");
    row.addComponents(btn);
  }
  return row;
}

function buildActionsRow(ownerId: string, status: DungeonStatus, themeId = "mine") {
  const row = new ActionRowBuilder<ButtonBuilder>();
  const small = status.potions.small;
  const medium = status.potions.medium;
  const large = status.potions.large;
  const full = status.hp >= status.hpMax;
  // 三瓶各一個按鈕，玩家自己選；沒持有的 disable。HP 滿時全 disable。
  const mkBtn = (tier: string, emoji: string, name: string, count: number) =>
    new ButtonBuilder()
      .setCustomId(`${RAID_HEAL_PREFIX}${ownerId}_${tier}_${themeId}`)
      .setLabel(`${emoji} ${name}（${count}）`)
      .setStyle(count > 0 && !full ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(count <= 0 || full);
  row.addComponents(mkBtn("small", "💊", "小", small));
  row.addComponents(mkBtn("medium", "💊", "中", medium));
  row.addComponents(mkBtn("large", "💊", "大", large));
  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`${RAID_PANEL_PREFIX}${ownerId}_${themeId}_r`)
      .setLabel("🔄 重整")
      .setStyle(ButtonStyle.Secondary),
  );
  row.addComponents(potionSettingsButton(ownerId, themeId));
  return row;
}

// Phase H+ 設定面板：自動藥水開關 + 用哪瓶優先
function buildSettingsPanel(ownerId: string, status: DungeonStatus, themeId = "mine") {
  const TIER_LABELS = {
    smallest: "最小可用瓶（最省，預設）",
    largest: "最大可用瓶（救急）",
    small: "只用小瓶",
    medium: "只用中瓶",
    large: "只用大瓶",
  };
  const autoPotion = status.autoPotion !== false;
  const tier = status.autoPotionTier || "smallest";
  const autoStamina = status.autoStamina === true;
  const staTier = status.autoStaminaTier || "smallest";

  // 開鎮後沒有體力藥水、手動補血與舊面板，只留生命藥水的設定
  const live = isTownLive();
  const stateLines = [
    `💊 自動生命藥水：**${autoPotion ? "✅ 開啟" : "⛔ 關閉"}**（${TIER_LABELS[tier] || tier}）`,
    live
      ? "-# 地城出勤時 HP ≤ 30% 會自動補血；關閉後就不會用到生命藥水。"
      : "-# HP ≤ 30% 時自動補血；關閉時戰鬥中完全不自動吃，請在面板手動補血。",
  ];
  if (!live) stateLines.push(
    `🥤 自動體力藥水：**${autoStamina ? "✅ 開啟" : "⛔ 關閉"}**（${TIER_LABELS[staTier] || staTier}）`,
    "-# 體力不足以進場時自動喝體力藥水補到夠；關閉時需自己按按鈕喝。",
  );

  const toggleSelect = new StringSelectMenuBuilder()
    .setCustomId(`${RAID_PREF_TOGGLE_PREFIX}${ownerId}_${themeId}`)
    .setPlaceholder("自動生命藥水：開 / 關")
    .addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel("✅ 開啟自動生命藥水（HP ≤ 30% 自動吃）")
        .setValue("on")
        .setDefault(autoPotion),
      new StringSelectMenuOptionBuilder()
        .setLabel(live ? "⛔ 關閉自動生命藥水" : "⛔ 關閉自動生命藥水（完全手動補血）")
        .setValue("off")
        .setDefault(!autoPotion),
    );
  const tierSelect = new StringSelectMenuBuilder()
    .setCustomId(`${RAID_PREF_TIER_PREFIX}${ownerId}_${themeId}`)
    .setPlaceholder("生命藥水用哪瓶優先")
    .addOptions(
      new StringSelectMenuOptionBuilder().setLabel("最小可用瓶（小→中→大，最省）").setValue("smallest").setDefault(tier === "smallest"),
      new StringSelectMenuOptionBuilder().setLabel("最大可用瓶（大→中→小，救急）").setValue("largest").setDefault(tier === "largest"),
      new StringSelectMenuOptionBuilder().setLabel("只用 💊 小瓶").setValue("small").setDefault(tier === "small"),
      new StringSelectMenuOptionBuilder().setLabel("只用 💊 中瓶").setValue("medium").setDefault(tier === "medium"),
      new StringSelectMenuOptionBuilder().setLabel("只用 💊 大瓶").setValue("large").setDefault(tier === "large"),
    );
  const staToggleSelect = new StringSelectMenuBuilder()
    .setCustomId(`${RAID_PREF_STAMINA_TOGGLE_PREFIX}${ownerId}_${themeId}`)
    .setPlaceholder("自動體力藥水：開 / 關")
    .addOptions(
      new StringSelectMenuOptionBuilder()
        .setLabel("✅ 開啟自動體力藥水（體力不足自動喝）")
        .setValue("on")
        .setDefault(autoStamina),
      new StringSelectMenuOptionBuilder()
        .setLabel("⛔ 關閉自動體力藥水（自己手動喝）")
        .setValue("off")
        .setDefault(!autoStamina),
    );
  const staTierSelect = new StringSelectMenuBuilder()
    .setCustomId(`${RAID_PREF_STAMINA_TIER_PREFIX}${ownerId}_${themeId}`)
    .setPlaceholder("體力藥水用哪瓶優先")
    .addOptions(
      new StringSelectMenuOptionBuilder().setLabel("最小可用瓶（小→中→大，最省）").setValue("smallest").setDefault(staTier === "smallest"),
      new StringSelectMenuOptionBuilder().setLabel("最大可用瓶（大→中→小，救急）").setValue("largest").setDefault(staTier === "largest"),
      new StringSelectMenuOptionBuilder().setLabel("只用 🥤 小瓶").setValue("small").setDefault(staTier === "small"),
      new StringSelectMenuOptionBuilder().setLabel("只用 🧴 中瓶").setValue("medium").setDefault(staTier === "medium"),
      new StringSelectMenuOptionBuilder().setLabel("只用 🍶 大瓶").setValue("large").setDefault(staTier === "large"),
    );

  const container = new ContainerBuilder()
    .setAccentColor(0x3498db)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(live ? "## ⚙️ 生命藥水設定" : "## ⚙️ 地下城設定"))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(stateLines.join("\n")))
    .addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(toggleSelect))
    .addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(tierSelect));
  if (live) return container;

  return container
    .addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(staToggleSelect))
    .addActionRowComponents(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(staTierSelect))
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`${RAID_PANEL_PREFIX}${ownerId}_${themeId}`)
          .setLabel("⬅️ 回主面板")
          .setStyle(ButtonStyle.Primary),
      ),
    );
}

async function buildEntryPanel(client: Client, interaction: CommandEntryInteraction, { themeId = "mine" } = {}) {
  const status = await dungeonService.getDungeonStatus(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    member: interaction.member,
  });
  // 防呆：選了未解鎖的主題就 fallback 回礦坑
  const requested = floorService.themeUnlockState(status.profile, status.level, themeId);
  if (!requested.unlocked) themeId = "mine";
  const floorStates = floorService.listFloors(status.profile, status.level, themeId);

  // mini-BOSS 遭遇：解鎖（蓄力滿）時 BOSS「當道」，強制先處理才能打一般樓層。
  const mbState = floorService.miniBossUnlockState(status.profile, status.level, themeId);
  const bossPending = mbState.unlocked;

  // 當前主題的中文標題
  const themesAll = floorService.listThemes(status.profile, status.level);
  const curTheme = (dungeon?.themes || []).find((t) => t.id === themeId) || { id: "mine", name: "礦坑", emoji: "⛏️" };

  const container = new ContainerBuilder()
    .setAccentColor(status.hpCritical ? 0xe74c3c : status.hpLow ? 0xfaa61a : 0x3498db)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent("## ⚔️ 地下城"))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(statusLines(status).join("\n")))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**選擇樓層挑戰**（${curTheme.emoji || ""} ${curTheme.name}主題）`));

  // 主題切換按鈕（依解鎖狀態 disable，鎖定者加 🔒 emoji）
  const themeRow = new ActionRowBuilder<ButtonBuilder>();
  for (const ts of themesAll) {
    const t = ts.theme;
    const btn = new ButtonBuilder()
      .setCustomId(`${RAID_PANEL_PREFIX}${interaction.user.id}_${t.id}`)
      .setLabel(`${t.emoji || ""} ${t.name}`)
      .setStyle(t.id === themeId ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(!ts.unlocked || t.id === themeId);
    if (!ts.unlocked) btn.setEmoji("🔒");
    themeRow.addComponents(btn);
  }

  const lines: string[] = [];
  for (const fs of floorStates) {
    if (fs.unlocked) {
      const f = fs.floor;
      lines.push(`${f.emoji || ""} **${f.floor}F ${f.name}** ・ 體力 -${f.staminaCost} ・ 獎勵 ×${f.rewardMultiplier}`);
    } else if (fs.reason === "level") {
      const f = fs.floor;
      lines.push(`🔒 ${f.emoji || ""} ${f.floor}F ${f.name} — 解鎖：等級 ${fs.requirement.level}（目前 Lv.${fs.progress.level}）`);
    } else if (fs.reason === "prereq_clears") {
      const f = fs.floor;
      lines.push(`🔒 ${f.emoji || ""} ${f.floor}F ${f.name} — 解鎖：${fs.progress.floor}F 通關 ${fs.requirement.count} 次（目前 ${fs.progress.cleared} 次）`);
    }
    // theme_locked / unknown_floor 沒有 floor 定義，跳過（listFloors 只會在主題本身被鎖時產生）
  }
  if (bossPending) {
    lines.push(`-# ⚔️ **${mbState.miniBoss.name} 擋在前方！** 一般樓層暫時封鎖，先迎戰或去準備。`);
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join("\n")));
  container.addActionRowComponents(buildFloorActionRow(interaction.user.id, floorStates, themeId, bossPending));
  container.addActionRowComponents(themeRow);
  container.addActionRowComponents(buildActionsRow(interaction.user.id, status, themeId));

  // 武器快斷 / 已退回赤手 → 面板直接附「去合成」捷徑。
  const weaponNeedsCraft =
    status.weapon === "fist" ||
    (typeof status.weaponDurability === "number" &&
      status.weaponDurability <= warnThresholds().low);
  if (weaponNeedsCraft) {
    const btn = craftLinkButton(interaction.guildId, status.weapon === "fist" ? "🛠️ 去合成武器" : "🛠️ 武器快斷了，去合成");
    if (btn) container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(btn));
  }

  // Phase H+ mini-BOSS 遭遇：蓄力滿即「當道」，強制迎戰（但可先去準備補血/換裝）。
  if (bossPending) {
    const mb = mbState.miniBoss;
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `## ⚔️ 遭遇 mini-BOSS：${mb.emoji || ""} ${mb.name}！\n` +
          `👹 HP ${mb.hp.toLocaleString()} ・ ATK ${mb.atk}\n` +
          `-# 體力 -${mb.staminaCost || 3} ・ 武器耐久 -${mb.weaponDurabilityCost || 4} ・ 必掉傳說碎片 ×1 ・ 屠龍累積 +1\n` +
          `-# ⚡ 單次遭遇：打過一場（不論勝敗）就要重新刷 5F 才會再遇到。`,
        ),
      )
      .addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(`${RAID_BOSS_PREFIX}${interaction.user.id}_${themeId}`)
            .setLabel(`⚔️ 迎戰 ${mb.name}`)
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId(`${RAID_PREP_PREFIX}${interaction.user.id}_${themeId}`)
            .setLabel("🛡️ 先去準備")
            .setStyle(ButtonStyle.Secondary),
        ),
      );
  } else if (mbState.reason === "prereq_clears") {
    const p = mbState.progress || {};
    const r = mbState.requirement || {};
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        r.recharge
          ? `-# 👹 mini-BOSS 蓄力中：擊敗後需再通關 5F ×${r.clears} 才能再挑戰（已刷 ${p.cleared} 次）`
          : `-# 👹 mini-BOSS：當前主題 5F 通關 ${r.clears} 次解鎖（目前 ${p.cleared} 次）`,
      ),
    );
  }

  // 主題鎖定條件提示（顯示尚未解鎖的主題該怎麼解）
  const lockedThemes = themesAll.filter((t) => !t.unlocked);
  if (lockedThemes.length) {
    const tlines = lockedThemes.map((ts) => {
      if (ts.unlocked) return "";
      const t = ts.theme;
      if (ts.reason === "level") return `-# 🔒 ${themeLabel(t)} — 等級 ${ts.requirement.level}`;
      return `-# 🔒 ${themeLabel(t)} — ${ts.progress.preTheme} 主題 ${ts.progress.preFloor}F 通關 ${ts.requirement.prereqClears} 次`;
    }).filter(Boolean);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(tlines.join("\n")));
  }
  return container;
}

// 死亡懲罰掉物名稱（依 kind 走 mining/fishing/farming 名稱表，避免印出原始 key — CLAUDE.md #9）
function deathDropLabel(drop: { kind: string; key: string; qty?: number }) {
  const { farming, fishing } = require("../../config");
  if (drop.kind === "ore") return oreLabel(drop.key);
  if (drop.kind === "fish") {
    const f = fishing?.fish?.[drop.key] || {};
    return `${f.emoji || "🐟"} ${f.name || drop.key}`;
  }
  if (drop.kind === "veggie") {
    const c = farming?.crops?.[drop.key] || {};
    return `${c.emoji || "🌱"} ${c.name || drop.key}`;
  }
  return drop.key;
}

function buildBattleResultPanel(
  ownerId: string,
  result: DungeonResult,
  {
    bossPending = false,
    bossName = "BOSS",
    guildId = null,
  }: { bossPending?: boolean; bossName?: string; guildId?: string | null } = {},
) {
  const container = new ContainerBuilder();
  const isWin = result.won;
  container.setAccentColor(isWin ? 0x2ecc71 : 0xe74c3c);

  // H6：mini-BOSS 標題不重複 emoji。普通樓層仍走「樓層 emoji + 樓層名 + 主題」格式。
  const headLabel = result.isMiniBoss
    ? `🏆 mini-BOSS：${result.monster?.emoji} ${result.monster?.name}`
    : `${result.floorEmoji || ""} ${result.floor}F ${result.floorName || ""}`.trim();
  // 一般樓層勝利標題掛上通關評價（S / A / B），讓每場結果更有成就感。
  const grade = isWin && !result.isMiniBoss ? clearGrade(result) : null;
  const gradeTag = grade ? ` ${grade.emoji}${grade.tag}` : "";
  const title = isWin
    ? `## ⚔️ ${headLabel} — ✅ 勝利！${gradeTag}（${result.turns} 回合）`
    : result.battleResult === "draw"
      ? `## ⏳ ${headLabel} — 戰鬥逾時（${result.turns} 回合，視同失敗）`
      : `## 💀 ${headLabel} — 戰鬥失敗（${result.turns} 回合）`;

  // 副標：mini-BOSS 已在頭部寫過怪物名，這裡不重複；一般樓層顯示怪物。
  const subline = result.isMiniBoss
    ? ""
    : `\n你${isWin ? "擊敗" : "不敵"} **${result.monster?.emoji} ${result.monster?.name}**`;
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`${title}${subline}`),
  );
  container.addSeparatorComponents(new SeparatorBuilder());

  const stateLines: string[] = [];
  stateLines.push(`❤️ HP：${result.hpBefore} → **${result.hpAfter}/${result.hpMax}** \`${hpBar(result.hpAfter ?? 0, result.hpMax ?? 0)}\``);
  if (result.shieldBefore != null) {
    stateLines.push(
      shieldDurabilityWarnLine(result.shield ?? "", result.shieldAfter ?? 0, result.isMiniBoss) ||
        `🛡️ 盾耐久：${result.shieldBefore} → ${result.shieldAfter}`,
    );
  }
  stateLines.push(`🔋 體力：${result.staminaBefore} → ${result.staminaAfter}/${result.staminaMax}`);
  if ((result.autoStamina?.drank ?? 0) > 0) {
    const summary = (result.autoStamina?.tiers || []).map((t) => potionTierLabel(t)).join("、");
    stateLines.push(`-# 🥤 自動喝了體力藥水（${summary}）補足體力進場`);
  }
  if (result.weaponDurabilityAfter != null) {
    const warnLine = weaponDurabilityWarnLine(
      result.weaponBefore,
      result.weaponDurabilityAfter,
      result.weaponDurabilityCost,
    );
    stateLines.push(
      warnLine ||
        `⚔️ 武器耐久：${weaponLabel(result.weaponBefore)} 剩 ${result.weaponDurabilityAfter}（-${result.weaponDurabilityCost}）`,
    );
  } else if (result.weaponBroke) {
    stateLines.push(`⚔️ ${weaponLabel(result.weaponBefore)} 耐久耗盡，已退回赤手空拳！`);
  }
  if (result.damageDealt) stateLines.push(`-# 造成 ${result.damageDealt} 傷害・受 ${result.damageTaken} 傷害・暴擊 ${result.critCount} 次・格擋 ${result.blockCount} 次`);
  if ((result.xpGained ?? 0) > 0) stateLines.push(`⭐ 經驗值：**+${result.xpGained}**`);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(stateLines.join("\n")));

  // 戰報敘事：亮點（逆轉 / 連暴 / 速殺…）＋ 隨機氣氛台詞，讓每場戰鬥讀起來更有戲。
  const flavorParts: string[] = [];
  const highlight = battleHighlight(result);
  if (highlight) flavorParts.push(highlight);
  const flavor = battleFlavor(result);
  if (flavor) flavorParts.push(`-# ${flavor}`);
  if (flavorParts.length) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(flavorParts.join("\n")));
  }

  if (isWin) {
    container.addSeparatorComponents(new SeparatorBuilder());
    const lootLines: string[] = [];
    // 通關保底金幣獨立顯示；戰利品骰出的金幣（含折算）扣掉保底才是「掉落的金幣」。
    const clearBonus = result.clearRewardCoins || 0;
    const lootCoins = Math.max(0, (result.coinsGained || 0) - clearBonus);
    if (result.oreGained) {
      lootLines.push(
        result.oreOverflowToCoins
          ? `背包已滿：${oreLabel(result.oreGained.ore)} ×${result.oreGained.qty} 折算為 +${lootCoins.toLocaleString()} ${COIN_EMOJI}`
          : `${oreLabel(result.oreGained.ore)} ×${result.oreGained.qty}`,
      );
    }
    if (result.legendaryGained) lootLines.push(`✨ 傳說素材碎片 ×${result.legendaryGained}`);
    if (result.potionGained) lootLines.push(`🍀 幸運藥水 ×${result.potionGained}`);
    if (result.ticketGained) lootLines.push(`🎫 CD 縮短券 ×${result.ticketGained}`);
    if (result.slimeGained) lootLines.push(`💧 怪物黏液 ×${result.slimeGained}`);
    if (result.seedGained?.qty) {
      const seedName =
        result.seedGained.seedKey === "seed_strawberry" ? "🍓 草莓種子"
        : result.seedGained.seedKey === "seed_black_rose" ? "🌹 黑玫瑰種子"
        : `🌱 ${result.seedGained.seedKey}`;
      lootLines.push(`${seedName} ×${result.seedGained.qty}`);
    }
    if (!result.oreGained && lootCoins > 0) lootLines.push(`+${lootCoins.toLocaleString()} ${COIN_EMOJI}`);
    if (clearBonus > 0) lootLines.push(`🏅 通關保底 +${clearBonus.toLocaleString()} ${COIN_EMOJI}`);
    if (!lootLines.length) lootLines.push("這次什麼都沒掉落…");
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`✨ **戰利品**\n${lootLines.join("\n")}`));
    if (result.floorEvents?.length) {
      for (const ev of result.floorEvents) {
        container.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`🎉 **新樓層解鎖！** ${ev.floor}F 已開放挑戰`),
        );
      }
    }
    if (result.undeadCurse) {
      const uc = result.undeadCurse;
      const parts: string[] = [];
      if (uc.coinLoss > 0) parts.push(`奪走 ${uc.coinLoss.toLocaleString()} ${COIN_EMOJI}`);
      if ((uc.hpDrained ?? 0) > 0) parts.push(`吸走 ${uc.hpDrained} HP`);
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `👻 **亡靈軍團作祟！** 斷劍怨靈纏上了你${parts.length ? `，${parts.join("、")}` : ""}\n-# 亡靈制詛咒生效中——把傳說級以上的劍砍斷太多次的報應。`,
        ),
      );
    }
  } else if (result.deathDrop) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# 死亡懲罰：背包遺失 ${deathDropLabel(result.deathDrop)} ×${result.deathDrop.qty}`),
    );
  }

  if (result.encounter) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${result.encounter.emoji} **突發事件：${result.encounter.name}**\n${result.encounter.body}`,
      ),
    );
  }

  // 選擇事件：帶選項的互動事件，玩家點選後才擲骰結算（見 choiceEventService）。
  if (result.choiceEvent?.options?.length) {
    const ce = result.choiceEvent;
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${ce.emoji || "❓"} **事件：${ce.name}**\n${ce.text}\n-# 👇 選一個行動（只能選一次）`,
      ),
    );
    const crow = new ActionRowBuilder<ButtonBuilder>();
    ce.options.slice(0, 5).forEach((o, idx) => {
      const btn = new ButtonBuilder()
        .setCustomId(`${RAID_CHOICE_PREFIX}${ownerId}_${idx}_${ce.id}`)
        .setLabel(o.label)
        .setStyle(ButtonStyle.Primary);
      if (o.emoji) btn.setEmoji(o.emoji);
      crow.addComponents(btn);
    });
    container.addActionRowComponents(crow);
  }

  const potionsAfter = result.potionsAfter || { small: 0, medium: 0, large: 0 };
  const hasPotion = (potionsAfter.small + potionsAfter.medium + potionsAfter.large) > 0;
  // 補血預設用最小可用瓶（與戰中自動藥水規則一致，避免浪費）
  const healTier = potionsAfter.small > 0 ? "small" : potionsAfter.medium > 0 ? "medium" : potionsAfter.large > 0 ? "large" : null;
  // mini-BOSS 打完一場就消耗遭遇（勝敗皆然），無法立刻再戰同一隻 → 主鈕給「繼續打該層」，
  // 讓玩家直接重刷 5F 累積下一次遭遇。
  // 一般樓層戰後若 mini-BOSS 已蓄力滿（當道），強制把主鈕換成「迎戰 BOSS」，
  // 不提供再戰 / 換樓層等刷樓層選項，避免玩家用結算面板繞過 BOSS。
  const row = new ActionRowBuilder<ButtonBuilder>();
  if (result.isMiniBoss) {
    // mini-BOSS 打完（勝敗皆消耗遭遇）→ 想再遇到得重刷該層，直接給「繼續打該層」捷徑。
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`${RAID_AGAIN_PREFIX}${ownerId}_${result.theme}_${result.floor}`)
        .setLabel(`⚔️ 繼續打 ${result.floor}F`)
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`${RAID_PANEL_PREFIX}${ownerId}_${result.theme}`)
        .setLabel("⬅️ 回主面板")
        .setStyle(ButtonStyle.Secondary),
    );
  } else if (bossPending) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`${RAID_BOSS_PREFIX}${ownerId}_${result.theme}`)
        .setLabel(`⚔️ 迎戰 ${bossName}`)
        .setStyle(ButtonStyle.Danger),
    );
  } else {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`${RAID_AGAIN_PREFIX}${ownerId}_${result.theme}_${result.floor}`)
        .setLabel(`⚔️ 再戰 ${result.floor}F`)
        .setStyle(ButtonStyle.Primary),
    );
  }
  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`${RAID_LOG_PREFIX}${ownerId}_${result.runId}`)
      .setLabel("📜 戰鬥日誌")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`${RAID_HEAL_PREFIX}${ownerId}_${healTier || "none"}_${result.theme}`)
      .setLabel(hasPotion ? `💊 補血（最小瓶）` : "💊 無生命藥水")
      .setStyle(
        hasPotion && (result.hpAfter ?? 0) < (result.hpMax ?? 0)
          ? ButtonStyle.Success
          : ButtonStyle.Secondary,
      )
      .setDisabled(!hasPotion || (result.hpAfter ?? 0) >= (result.hpMax ?? 0)),
  );
  if (!result.isMiniBoss && !bossPending) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`${RAID_PANEL_PREFIX}${ownerId}_${result.theme}`)
        .setLabel("⚙️ 換樓層")
        .setStyle(ButtonStyle.Secondary),
    );
  }
  container.addActionRowComponents(row);
  if (bossPending) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ⚔️ ${bossName} 已擋在前方，必須先迎戰才能繼續探索。`,
      ),
    );
  }

  if (result.legendarySwordBroke) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `💥 **${weaponLabel(result.weaponBefore)} 應聲斷裂！** 你的斷劍紀錄 +1，已公開播報。\n-# 斷劍榜每週一結算，本週斷最多的人封為 ☠️ 斷劍王、遭亡靈制詛咒纏身（\`/排行榜\` → 斷劍王）。到 /合成 再打一把。`,
      ),
    );
  } else if (result.weaponBroke) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent("-# 你的武器斷了！到 /合成 打一把新的，或到 /裝備 用劣質磨石修復。"),
    );
  }

  // 武器已斷 / 耐久偏低 → 附「去合成」捷徑按鈕。
  const weaponNeedsCraft =
    result.weaponBroke ||
    (result.weaponDurabilityAfter != null &&
      result.weaponDurabilityAfter <= warnThresholds(result.weaponDurabilityCost).low);
  if (weaponNeedsCraft) {
    const btn = craftLinkButton(guildId);
    if (btn) container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(btn));
  }

  if ((result.hpAfter ?? 0) < (result.hpMax ?? 0) * 0.3) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent("-# ❤️ HP 偏低，建議補血或先休息再戰。/商店 → 挖礦道具 有生命藥水。"),
    );
  }
  return container;
}

// 通關評價：回合數相對該樓層 expectedTurns 給 S / A / B；
// 拿到稀有掉落（傳說碎片 / 黃金 / 鑽石）再升一級（最高 S）。
const GRADE_EMOJI = { S: "⚡", A: "⚔️", B: "😮‍💨" };
function clearGrade(result: DungeonResult) {
  const [lo, hi] = result.expectedTurns || [];
  const turns = result.turns ?? 0;
  let grade = "B";
  if (typeof lo === "number" && turns <= lo) grade = "S";
  else if (typeof hi === "number" && turns <= hi) grade = "A";

  const rareOre = result.oreGained && !result.oreOverflowToCoins &&
    (result.oreGained.ore === "gold" || result.oreGained.ore === "diamond");
  if (((result.legendaryGained ?? 0) > 0 || rareOre) && grade !== "S") {
    grade = grade === "B" ? "A" : "S";
  }
  return { tag: `【${grade}】`, emoji: GRADE_EMOJI[grade as keyof typeof GRADE_EMOJI] };
}

// 戰報亮點：從本場數據挑一句最有戲的描述（優先序：逆轉 > 完美 > 連暴 > 速殺 > 鐵壁）。
// 沒有特別亮點就回 null，不硬湊。
function battleHighlight(result: DungeonResult) {
  const ratio = result.hpMax ? (result.hpAfter ?? 0) / result.hpMax : 1;
  if (result.won) {
    if (ratio > 0 && ratio < 0.15) return "🔥 千鈞一髮的逆轉勝——只差一步就要倒下！";
    if ((result.damageDealt ?? 0) > 0 && result.damageTaken === 0) return "✨ 毫髮無傷的完美勝利！";
    if ((result.critCount ?? 0) >= 3) return `⚡ 華麗連擊！本場暴擊 ${result.critCount} 次，打得對手毫無還手之力。`;
    const [lo] = result.expectedTurns || [];
    if (typeof lo === "number" && (result.turns ?? 0) <= lo) return "💨 速戰速決，乾淨俐落！";
    if ((result.blockCount ?? 0) >= 3) return `🛡️ 銅牆鐵壁，格擋 ${result.blockCount} 次穩如泰山。`;
    return null;
  }
  if (result.battleResult === "draw") return "⏳ 纏鬥到體力見底，只能鳴金收兵。";
  if ((result.damageDealt ?? 0) > 0 && result.monster?.hp != null) {
    return "💀 差一點就翻盤……可惜還是倒下了。";
  }
  return null;
}

// 隨機氣氛台詞（config: dungeon.flavor），依勝負 / 是否 mini-BOSS 取池。
function battleFlavor(result: DungeonResult) {
  const f = dungeon?.flavor || {};
  let pool;
  if (result.isMiniBoss) pool = result.won ? f.boss_win : f.boss_lose;
  else if (result.won) pool = f.win;
  else if (result.battleResult === "draw") pool = f.draw;
  else pool = f.lose;
  if (!Array.isArray(pool) || !pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

// 事件播報行：事件名稱 ＋ 結果。
// 戰鬥型事件（精英 / 突襲 / 賭注）用 outcome 顯示勝負；其餘獎勵事件顯示拿到的物品。
// 兩者都沒有就不顯示，避免洗版。
function encounterBroadcastLine(result: DungeonResult) {
  const enc = result.encounter;
  if (!enc) return "";
  const detail = Array.isArray(enc.loot) && enc.loot.length
    ? enc.loot.join("、")
    : (enc.outcome || "");
  if (!detail) return "";
  return `\n　　${enc.emoji || "🎲"} ${enc.name} → ${detail}`;
}

// 公開精簡播報（dungeon.json.channelId 頻道）。一行訊息，不洗版。
function publicBroadcastContent(displayName: string, result: DungeonResult) {
  const f = `${result.floorEmoji || ""} ${result.floor}F ${result.floorName || ""}`.trim();
  let encLine = encounterBroadcastLine(result);
  const specials: string[] = [];
  if (result.legendarySwordBroke) specials.push(`💥 ${weaponLabel(result.weaponBefore)}斷裂！`);
  if (result.undeadCurse) specials.push("👻 亡靈軍團作祟");
  if (specials.length) encLine += `\n　　${specials.join(" ・ ")}`;
  if (result.isMiniBoss) {
    if (result.won) {
      const total = result.dragonSlayerTotal ?? null;
      const tail = total != null ? `屠龍累積 **${total}/${DRAGON_HEIR_THRESHOLD}**` : `屠龍累積 +1`;
      return `🏆 **${displayName}** 擊敗 ${result.monster?.emoji || ""} ${result.monster?.name}！${tail}` + encLine;
    }
    return `💀 **${displayName}** 挑戰 ${result.monster?.emoji || ""} ${result.monster?.name} 失敗，撐了 ${result.turns} 回合` + encLine;
  }
  if (result.won) {
    const lootBrief: string[] = [];
    if (result.oreGained && !result.oreOverflowToCoins) lootBrief.push(`${oreLabel(result.oreGained.ore)} ×${result.oreGained.qty}`);
    if (result.legendaryGained) lootBrief.push(`✨碎片×${result.legendaryGained}`);
    if ((result.coinsGained ?? 0) > 0)
      lootBrief.push(`+${(result.coinsGained ?? 0).toLocaleString()} ${COIN_EMOJI}`);
    const tail = lootBrief.length ? ` ・ ${lootBrief.join("、")}` : "";
    const { tag, emoji } = clearGrade(result);
    return `${tag}${emoji} **${displayName}** 通過 ${f}（${result.turns} 回合）${tail}` + encLine;
  }
  if (result.battleResult === "draw") {
    return `⏳ **${displayName}** 在 ${f} 戰鬥逾時撤退（${result.turns} 回合）` + encLine;
  }
  return `💀 **${displayName}** 在 ${f} 倒下了（撐了 ${result.turns} 回合）` + encLine;
}

// 戰前低 HP 確認面板：HP < 30% 時點樓層按鈕觸發，避免新手不小心送頭。
function buildLowHpConfirmPanel(
  ownerId: string,
  status: DungeonStatus,
  themeId: string,
  floor: number,
) {
  const f = ((dungeon?.floors || []) as FloorDef[]).find((x) => x.floor === floor) || ({} as Partial<FloorDef>);
  const container = new ContainerBuilder()
    .setAccentColor(0xe74c3c)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent("## ⚠️ HP 偏低，建議先補血"))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `目前 ❤️ HP **${status.hp}/${status.hpMax}**（${Math.round(status.hp / status.hpMax * 100)}%）` +
        `\n進入 ${f.emoji || ""} ${f.floor}F ${f.name || ""} 風險高，怪物 ATK 約 ${f.monsterAtkRange?.[0] || "?"}–${f.monsterAtkRange?.[1] || "?"}。`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 重傷狀態下 ATK ×0.8、暴擊率 ×0.5。建議先補血、或回換樓層改打低樓層。",
      ),
    );

  const small = status.potions.small;
  const medium = status.potions.medium;
  const large = status.potions.large;
  const hasPotion = (small + medium + large) > 0;
  const healTier = small > 0 ? "small" : medium > 0 ? "medium" : large > 0 ? "large" : null;

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${RAID_HEAL_PREFIX}${ownerId}_${healTier || "none"}_${themeId}`)
      .setLabel(hasPotion ? "💊 補血（最小瓶）" : "💊 無生命藥水")
      .setStyle(hasPotion ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(!hasPotion),
    new ButtonBuilder()
      .setCustomId(`${RAID_FORCE_PREFIX}${ownerId}_${themeId}_${floor}`)
      .setLabel(`⚠️ 強制進場 ${floor}F`)
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`${RAID_PANEL_PREFIX}${ownerId}_${themeId}`)
      .setLabel("❌ 取消（回面板）")
      .setStyle(ButtonStyle.Secondary),
  );
  container.addActionRowComponents(row);
  return container;
}

// 體力耗盡 → 選要喝哪個大小的體力藥水。只列持有中的規格，各級緊貼一顆「喝這瓶」按鈕。
function buildStaminaPotionPickPanel(ownerId: string, status: DungeonStatus) {
  const container = new ContainerBuilder()
    .setAccentColor(0x3498db)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent("## 🥤 要喝哪瓶體力藥水？"))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `目前 🔋 體力 **${status.stamina}/${status.staminaMax}**\n-# 選一個大小喝下，補完直接回主面板繼續探險。`,
      ),
    );

  const TIER_META: { tier: StaminaTier; emoji: string; label: string }[] = [
    { tier: "small", emoji: "🥤", label: "小" },
    { tier: "medium", emoji: "🧴", label: "中" },
    { tier: "large", emoji: "🍶", label: "大" },
  ];
  const empty: string[] = [];
  for (const t of TIER_META) {
    const field = dungeonService.STAMINA_POTION_TIERS?.[t.tier]?.field;
    const count = status.profile?.[field] || 0;
    if (count <= 0) {
      empty.push(`體力藥水（${t.label}）`);
      continue;
    }
    const restore = dungeonService.staminaPotionRestore(t.tier);
    const restoreText = restore >= 9999 ? "補滿體力" : `恢復 ${restore} 點體力`;
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `${t.emoji} **體力藥水（${t.label}）** ×${count}\n-# 立即${restoreText}（不超過上限）`,
          ),
        )
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId(`${RAID_USE_STAMINA_PREFIX}${ownerId}_${t.tier}`)
            .setLabel("喝這瓶")
            .setStyle(ButtonStyle.Success),
        ),
    );
  }
  if (empty.length) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# 尚無：${empty.join("・")}`),
    );
  }

  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${RAID_PANEL_PREFIX}${ownerId}`)
        .setLabel("⬅️ 回主面板")
        .setStyle(ButtonStyle.Secondary),
    ),
  );
  return container;
}

// BOSS 出戰準備面板：讓玩家在強制遭遇下，先補血 / 檢視裝備狀態再迎戰。
// 不消耗遭遇（沒真的打），只是「暫緩」；準備好按「迎戰」才進場。
function buildBossPrepPanel(
  ownerId: string,
  status: DungeonStatus,
  themeId: string,
  miniBoss?: MiniBossLike | null,
) {
  const mb: Partial<MiniBossLike> = miniBoss || {};
  const container = new ContainerBuilder()
    .setAccentColor(0xfaa61a)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent("## 🛡️ 出戰準備"))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(statusLines(status).join("\n")));

  const potions = status.potions || { small: 0, medium: 0, large: 0 };
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `🎒 生命藥水：💊 小 ${potions.small}・中 ${potions.medium}・大 ${potions.large}`,
    ),
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `-# 👹 ${mb.name || "mini-BOSS"} 正在等你（HP ${(mb.hp || 0).toLocaleString()} ・ ATK ${mb.atk || "?"}）。準備好就迎戰！\n` +
      `-# 換裝到 /裝備・打新武器到 /合成・補生命/體力藥水到 /商店 → 地下城道具。`,
    ),
  );

  container.addActionRowComponents(buildActionsRow(ownerId, status, themeId));
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`${RAID_BOSS_PREFIX}${ownerId}_${themeId}`)
        .setLabel(`⚔️ 準備好了，迎戰 ${mb.name || "BOSS"}`)
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`${RAID_PANEL_PREFIX}${ownerId}_${themeId}`)
        .setLabel("⬅️ 回主面板")
        .setStyle(ButtonStyle.Secondary),
    ),
  );
  return container;
}

async function showEntryPanel(client: Client, interaction: CommandEntryInteraction) {
  const container = await buildEntryPanel(client, interaction);
  if (interaction.deferred || interaction.replied) {
    return interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });
  }
  return interaction.reply({
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  });
}

// 統一的地下城執行流程；/地下城、「繼續探索」、「繼續（折金幣）」共用。
async function executeDungeon(client: Client, interaction: CommandEntryInteraction, { allowOverflow = false } = {}) {
  let dungeonResult:
    | Awaited<ReturnType<typeof dungeonService.enterDungeon>>
    | null = null;
  try {
    dungeonResult = await dungeonService.enterDungeon(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      member: interaction.member,
      username: interaction.user.username,
      allowOverflow,
    });
    const result = dungeonResult;

    if (!result.ok) {
      if (result.reason === "disabled") {
        return interaction.editReply("🔧 地下城系統尚未啟動！");
      }
      if (result.reason === "no_stamina") {
        const container = new ContainerBuilder()
          .setAccentColor(0xe74c3c)
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent("## 😮‍💨 體力耗盡"),
          )
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `🔋 目前體力：**0 / ${result.max}**\n` +
                (result.nextRegenAt
                  ? `下一點體力：<t:${Math.floor(result.nextRegenAt / 1000)}:R>（每小時回復 1 點）`
                  : "每小時回復 1 點，休息一下再來。"),
            ),
          );

        const potionCount = result.potionCount || 0;
        if (potionCount > 0) {
          container.addActionRowComponents(
            new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder()
                .setCustomId(`mining_use_stamina_potion_${interaction.user.id}`)
                .setLabel(`🧪 補充體力藥水（剩 ${potionCount} 瓶）`)
                .setStyle(ButtonStyle.Success),
            ),
          );
          container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              "-# 點上方按鈕立即補體力，補完再執行 /地下城 繼續探索。",
            ),
          );
        } else {
          container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              "-# 想立刻續命？到 /商店 → 挖礦道具 買體力藥水（每日上限 3 瓶）。",
            ),
          );
        }

        return interaction.editReply({
          components: [container],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      if (result.reason === "backpack_full") {
        const confirm = buildOverflowConfirmView({
          title: "背包已滿，無法收下戰利品礦石",
          body: "繼續探索的話，戰利品掉到礦會直接折成金幣入帳，其他類型獎勵不受影響。",
          used: result.used,
          cap: result.cap,
          confirmCustomId: `${DUNGEON_OVERFLOW_CONFIRM_PREFIX}${interaction.user.id}`,
          cancelCustomId: `${DUNGEON_OVERFLOW_CANCEL_PREFIX}${interaction.user.id}`,
          confirmLabel: "繼續探索（礦折金幣）",
        });
        return interaction.editReply({
          components: [confirm],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      return interaction.editReply("🔧 進地下城失敗，請稍後再試。");
    }

    if (result.encounterDiamond) {
      diamondAnnouncer
        .announceDiamond(client, {
          user: interaction.user,
          guildId: interaction.guildId as string,
          source: "encounter",
          qty: result.encounterDiamond,
          fallbackChannel: interaction.channel,
        })
        .catch(() => {});
    }

    const m = result.monster;
    const winPct = Math.round(result.winRate * 100);
    const subTag = result.staminaBonus > 0
      ? `（含 Twitch 訂閱加乘 +${result.staminaBonus}）`
      : "";
    const staminaLine = `🔋 體力：${result.stamina}/${result.staminaMax}${subTag}`;
    const name =
      displayNameOf(interaction.member, interaction.user.username);
    const continueRow = buildContinueRow(interaction.user.id, name);

    if (!result.won) {
      const container = new ContainerBuilder()
        .setAccentColor(0xe74c3c)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `# 💀 戰鬥失敗\n` +
              `你遭遇了 **${m.emoji} ${m.name}**（HP ${m.hp}）！\n` +
              `你的攻擊力 **${result.atk}**，勝率 **${winPct}%**…可惜這次落敗了，空手而歸。`,
          ),
        )
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`**狀態**\n${staminaLine}`),
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `**累積探索**\n${result.dungeonCount.toLocaleString()} 次`,
          ),
        );
      if (result.foodBuffLines?.length) {
        container.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `**🍽️ 食物加成**\n${result.foodBuffLines.join("\n")}`,
          ),
        );
      }
      container.addActionRowComponents(continueRow);
      appendCombatExtras(container, result, interaction);
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "-# 合成更好的武器能提升戰鬥力，提高勝率！",
        ),
      );
      const notifyInfo = await applyStaminaNotifyPre(
        client,
        interaction,
        container,
      );
      await interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
      });
      runPostTasks(client, interaction, result, notifyInfo);
      return;
    }

    const lootKind = result.loot.kind || result.loot.id;
    let rewardLine;
    if ((lootKind === "ore" || result.loot.id === "ore_fragment") && result.oreGained) {
      if (result.oreOverflowToCoins) {
        rewardLine =
          `🎒 背包已滿！戰利品 ${oreLabel(result.oreGained.ore)} ×${result.oreGained.qty} ` +
          `折算成 **+${result.coinsGained.toLocaleString()}** ${COIN_EMOJI}`;
      } else {
        rewardLine = `掉落 **${oreLabel(result.oreGained.ore)} ×${result.oreGained.qty}**！`;
      }
      if (result.oreGained.ore === "diamond" && !result.oreOverflowToCoins) {
        diamondAnnouncer
          .announceDiamond(client, {
            user: interaction.user,
            guildId: interaction.guildId as string,
            source: "dungeon",
            qty: result.oreGained.qty || 1,
            fallbackChannel: interaction.channel,
          })
          .catch(() => {});
      }
    } else if (lootKind === "coins") {
      rewardLine = `掉落 **+${result.coinsGained.toLocaleString()}** ${COIN_EMOJI}！`;
    } else if (lootKind === "fragment" || result.loot.id === "legendary_fragment") {
      rewardLine = `掉落 **✨ 傳說素材碎片 ×${result.legendaryGained}**！（合成 🔥 傳說之劍的材料）`;
    } else if (lootKind === "luck_potion") {
      rewardLine = `掉落 **🍀 幸運藥水 ×${result.potionGained}**！（挖礦時自動生效）`;
    } else if (lootKind === "cd_ticket") {
      rewardLine = `掉落 **🎫 CD 縮短券 ×${result.ticketGained}**！`;
    } else if (lootKind === "slime") {
      rewardLine = `掉落 **💧 怪物黏液 ×${result.slimeGained}**！（農場高階肥料 -25% 成長時間）`;
    } else if (lootKind === "seed" && result.seedGained) {
      const seedName = result.seedGained.seedKey === "seed_black_rose"
        ? "🌹 黑玫瑰種子"
        : result.seedGained.seedKey === "seed_strawberry"
        ? "🍓 草莓種子"
        : `🌱 ${result.seedGained.seedKey}`;
      rewardLine = `掉落 **${seedName} ×${result.seedGained.qty}**！（去 /農場 種下）`;
    } else {
      rewardLine = "雖然贏了，但這次什麼都沒掉落…運氣差了點。";
    }

    const winTitle = result.crit ? "⚡ 暴擊命中！戰鬥勝利！" : "⚔️ 戰鬥勝利！";

    const container = new ContainerBuilder()
      .setAccentColor(result.crit ? 0xf1c40f : 0x2ecc71)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# ${winTitle}\n` +
            `你擊敗了 **${m.emoji} ${m.name}**（HP ${m.hp}）！\n` +
            `戰鬥力 **${result.atk}** ・ 勝率 **${winPct}%**\n\n${rewardLine}`,
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**狀態**\n${staminaLine}`),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**累積探索**\n${result.dungeonCount.toLocaleString()} 次` +
            ((result.xpGained || 0) > 0 ? `\n⭐ 經驗值 **+${result.xpGained}**` : ""),
        ),
      );

    if (result.balance != null) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**目前餘額**\n${result.balance.toLocaleString()} ${COIN_EMOJI}`,
        ),
      );
    }

    if (result.foodBuffLines?.length) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**🍽️ 食物加成**\n${result.foodBuffLines.join("\n")}`,
        ),
      );
    }

    container.addActionRowComponents(continueRow);
    appendCombatExtras(container, result, interaction);
    const notifyInfo = await applyStaminaNotifyPre(
      client,
      interaction,
      container,
    );

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });
    runPostTasks(client, interaction, result, notifyInfo);
  } catch (error) {
    logger.error(`/地下城:\n${error}\n${errStack(error)}`);
    if (dungeonResult?.ok) {
      await dungeonService
        .rollbackDungeon(
          client,
          {
            userId: interaction.user.id,
            guildId: interaction.guildId as string,
            username: interaction.user.username,
            member: interaction.member,
          },
          dungeonResult,
        )
        .catch(() => {});
    }
    await interaction
      .editReply("🔧 地下城探索失敗，請呼叫舒舒！體力與物品已退回。")
      .catch(() => {});
  }
}

// /地下城 的面板：按鈕（繼續下一層）也會直接重跑這支，所以參數收 CommandEntryInteraction。
async function runPanel(client: Client, interaction: CommandEntryInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  // 頻道綁定：有設定地下城頻道就只允許在那裡使用，其他頻道回 ephemeral 提示
  // 例外：個人遊戲房豁免，讓玩家可以在自己房間裡玩。
  const boundChannel = guildChannelId(interaction.guildId, "dungeon");
  const inGameRoom = isGameRoom(interaction.channelId as string);
  if (boundChannel && interaction.channelId !== boundChannel && !inGameRoom) {
    const container = new ContainerBuilder()
      .setAccentColor(0xfaa61a)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent("## 🔒 請至指定頻道使用"),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `/地下城 面板僅限在 <#${boundChannel}> 使用。\n戰鬥結果會公開播報到該頻道，避免洗版其他頻道。`,
        ),
      );
    return interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
    });
  }
  try {
    return await showEntryPanel(client, interaction);
  } catch (err) {
    logger.error(`/地下城 panel: ${err}\n${errStack(err)}`);
    return interaction.editReply("🔧 地下城面板載入失敗，請呼叫舒舒！");
  }
}

const command: BibiCommand = {
  data: new SlashCommandBuilder()
    .setName("地下城")
    .setDescription("⚔️ 進入地下城面板挑樓層挑戰，HP 多回合戰鬥（體力 / 戰利品 / 解鎖進度都在面板看）")
    .setContexts(InteractionContextType.Guild),

  // 地下城頻道綁定改由 dungeon.json 的 channelId 決定（見 run() 內檢查），
  // 跳過依資料夾分流的 channelGuard，避免雙重檢查衝突（mining bucket 不含此頻道）。
  skipChannelGuard: true,

  run: (client, interaction) => runPanel(client, interaction),

  // 既有：給 handleDungeonContinue.js 用（「繼續探索」舊訊息按鈕仍可運作）

  // Phase H+：給 handleDungeonRaidButton.js 用
};

export = Object.assign(command, {
  CONTINUE_PREFIX,
  buildContinueRow,
  parseContinueId,
  executeDungeon,
  DUNGEON_OVERFLOW_CONFIRM_PREFIX,
  DUNGEON_OVERFLOW_CANCEL_PREFIX,
  RAID_PANEL_PREFIX,
  RAID_ENTER_PREFIX,
  RAID_LOG_PREFIX,
  RAID_HEAL_PREFIX,
  RAID_AGAIN_PREFIX,
  RAID_FORCE_PREFIX,
  RAID_BOSS_PREFIX,
  RAID_PREP_PREFIX,
  RAID_CHOICE_PREFIX,
  RAID_STAMINA_PICK_PREFIX,
  RAID_USE_STAMINA_PREFIX,
  RAID_SETTINGS_PREFIX,
  RAID_PREF_TOGGLE_PREFIX,
  RAID_PREF_TIER_PREFIX,
  RAID_PREF_STAMINA_TOGGLE_PREFIX,
  RAID_PREF_STAMINA_TIER_PREFIX,
  craftLinkButton,
  buildEntryPanel,
  buildBattleResultPanel,
  buildBossPrepPanel,
  buildLowHpConfirmPanel,
  buildStaminaPotionPickPanel,
  buildSettingsPanel,
  publicBroadcastContent,
  showEntryPanel,
  runPanel,
  dmWeaponLowDurability,
});
