// BOSS 共鬥按鈕處理（Phase C）
//
// customId：
//   boss_attack_<ownerId>  — 再次攻擊
//   boss_info_<ownerId>    — 查看戰況
//   boss_potion_<ownerId>  — 開體力藥水選瓶面板
//   boss_ammo_<ownerId>    — 對本場魔王投入封魔彈藥
//   boss_items_<ownerId>   — 開討伐道具面板
//   boss_item_<ownerId>_<itemKey> — 丟出某個討伐道具
//
// owner 驗證：customId 含 userId，只有本人能按。
import { displayNameOf } from "../../utils/memberRoles";
import { MessageFlags } from "discord.js";
import { boss } from "../../config";
import attackCmd = require("../../commands/boss/attack");
import infoCmd = require("../../commands/boss/boss");
import * as bossView from "../../features/boss/bossView";
import * as bossEngine from "../../features/boss/bossEngine";
import * as bossItems from "../../features/boss/bossItems";
import * as bossAnnouncer from "../../features/boss/bossAnnouncer";
import * as bossBoard from "../../features/boss/bossBoard";
import { settleAndAnnounce } from "../../features/boss/bossSettlement";
import { getOrCreate } from "../../features/mining/miningProfile";
import * as dungeonService from "../../features/mining/dungeonService";
import { deferReplySafe } from "../../utils/safeAck";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

const PREFIX_ATTACK = "boss_attack_";
const PREFIX_INFO = "boss_info_";
const PREFIX_POTION = "boss_potion_";
const PREFIX_AMMO = "boss_ammo_";
const PREFIX_ITEMS = "boss_items_";
const PREFIX_ITEM_USE = "boss_item_";

function parseOwner(customId: string) {
  if (customId.startsWith(PREFIX_ATTACK)) {
    return { action: "attack" as const, ownerId: customId.slice(PREFIX_ATTACK.length) };
  }
  if (customId.startsWith(PREFIX_INFO)) {
    return { action: "info" as const, ownerId: customId.slice(PREFIX_INFO.length) };
  }
  if (customId.startsWith(PREFIX_POTION)) {
    return { action: "potion" as const, ownerId: customId.slice(PREFIX_POTION.length) };
  }
  if (customId.startsWith(PREFIX_AMMO)) {
    return { action: "ammo" as const, ownerId: customId.slice(PREFIX_AMMO.length) };
  }
  // boss_items_ 必須排在 boss_item_ 前面：後者是前者的前綴，順序反了會把面板鈕當成道具鈕。
  if (customId.startsWith(PREFIX_ITEMS)) {
    return { action: "items" as const, ownerId: customId.slice(PREFIX_ITEMS.length) };
  }
  if (customId.startsWith(PREFIX_ITEM_USE)) {
    const rest = customId.slice(PREFIX_ITEM_USE.length);
    const sep = rest.indexOf("_");
    if (sep < 0) return null;
    return { action: "item_use" as const, ownerId: rest.slice(0, sep), itemKey: rest.slice(sep + 1) };
  }
  return null;
}

async function ephemeralError(interaction: ButtonInteraction, body: string) {
  const container = bossView.buildErrorContainer({
    title: "🚫 不是你的按鈕",
    body,
  });
  return interaction.reply({
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  });
}

async function handleBossButton(client: Client, interaction: ButtonInteraction) {
  if (!interaction.isButton()) return;

  // 置頂看板的共用攻擊鈕（無 owner 鎖，任何人都能點）
  if (interaction.customId === "boss_board_attack" || interaction.customId === "boss_board_combo") {
    const count = interaction.customId === "boss_board_combo" ? (boss?.maxHitsPerCommand ?? 3) : 1;
    try {
      if (!(await deferReplySafe(interaction, {}))) return;
      return await attackCmd.runAttack(client, interaction, count);
    } catch (e) {
      logger.error(`[BOSS] 看板攻擊鈕失敗：${errStack(e) || errMessage(e)}`);
      const payload = {
        components: [bossView.buildErrorContainer({ title: "❌ 操作失敗", body: "出了點狀況，請稍後再試。" })],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      };
      if (interaction.deferred || interaction.replied) return interaction.followUp(payload);
      return interaction.reply(payload);
    }
  }

  const parsed = parseOwner(interaction.customId);
  if (!parsed) return;
  if (interaction.user.id !== parsed.ownerId) {
    return ephemeralError(interaction, "這個按鈕是別人的，請自己 /攻擊 或 /boss 查看戰況。");
  }
  try {
    if (parsed.action === "attack") {
      if (!(await deferReplySafe(interaction, {}))) return;
      return await attackCmd.runAttack(client, interaction);
    }
    if (parsed.action === "info") {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      return await infoCmd.runInfo(client, interaction);
    }
    if (parsed.action === "ammo") {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const params = { userId: interaction.user.id, guildId: interaction.guildId as string };
      const result = await bossEngine.useSealingAmmo(client, params);
      if (!result.ok) {
        const ammo = await bossEngine.sealingAmmoState(client, params);
        return interaction.editReply({
          components: [bossView.buildSealingAmmoErrorContainer(result.reason, ammo)],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      return interaction.editReply({
        components: [
          bossView.buildSealingAmmoUsedContainer({
            userId: interaction.user.id,
            displayName: displayNameOf(interaction.member, interaction.user.username),
            result,
          }),
        ],
        flags: MessageFlags.IsComponentsV2,
      });
    }
    if (parsed.action === "items") {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      return await infoCmd.runItems(client, interaction);
    }
    if (parsed.action === "item_use") {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const params = { userId: interaction.user.id, guildId: interaction.guildId as string };
      const result = await bossItems.useItem(client, { ...params, username: interaction.user.username, itemKey: parsed.itemKey });
      if (!result.ok) {
        const inv = await bossItems.inventory(client, params);
        return interaction.editReply({
          components: [bossView.buildBossItemErrorContainer(result.reason, { def: result.def, inv })],
          flags: MessageFlags.IsComponentsV2,
        });
      }

      const displayName = displayNameOf(interaction.member, interaction.user.username);
      if (result.announcement) {
        bossAnnouncer
          .announceSkillEvents(client, interaction.guildId as string, [{
            text: result.announcement
              .replace(/\{user\}/g, displayName)
              .replace(/\{name\}/g, result.boss.name),
          }, ...(result.barEvents || [])])
          .catch(() => {});
      } else if (result.barEvents?.length) {
        bossAnnouncer.announceSkillEvents(client, interaction.guildId as string, result.barEvents).catch(() => {});
      }
      if (result.killed) {
        settleAndAnnounce(client, interaction.guild, result.boss.boss_id).catch((e) =>
          logger.error(`[BOSS] settle on item kill failed: ${e.message}`),
        );
      } else {
        bossBoard.scheduleRefresh(client, interaction.guildId as string, result.phaseChanged);
        if (result.phaseChanged) {
          bossAnnouncer.announcePhase(client, result.boss, result.phaseAfter).catch(() => {});
        }
      }

      return interaction.editReply({
        components: [bossView.buildBossItemUsedContainer({ userId: interaction.user.id, displayName, result })],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      });
    }
    if (parsed.action === "potion") {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const profile = await getOrCreate(client, interaction.user.id, interaction.guildId as string);
      const club = await dungeonService.getMemberClub(
        client,
        interaction.user.id,
        interaction.guildId as string,
      );
      const max = dungeonService.staminaMax(interaction.guildId!, interaction.member, club);
      const st = dungeonService.resolveStamina(profile, max);
      return interaction.editReply({
        components: [
          bossView.buildStaminaPotionPickerContainer({
            userId: interaction.user.id,
            displayName: displayNameOf(interaction.member, interaction.user.username),
            profile,
            stamina: st.stamina,
            staminaMax: max,
          }),
        ],
        flags: MessageFlags.IsComponentsV2,
      });
    }
  } catch (e) {
    logger.error(`[BOSS] 按鈕處理失敗：${errStack(e) || errMessage(e)}`);
    const container = bossView.buildErrorContainer({
      title: "❌ 操作失敗",
      body: "出了點狀況，請稍後再試。",
    });
    const payload = {
      components: [container],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    };
    if (interaction.deferred || interaction.replied) {
      return interaction.editReply(payload);
    }
    return interaction.reply(payload);
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [
  PREFIX_ATTACK, PREFIX_INFO, PREFIX_POTION, PREFIX_AMMO, PREFIX_ITEMS, PREFIX_ITEM_USE,
  "boss_board_attack", "boss_board_combo",
] as const;

export = Object.assign(handleBossButton, { customIdPrefixes });
