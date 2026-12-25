// 決鬥按鈕：
//   duel_accept_<duelId>   對手接受 → 判定勝負、發放彩池
//   duel_decline_<duelId>  對手拒絕 / 挑戰者取消 → 退回賭注
//   duel_history           看自己的戰績（私人回覆）

import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags
} from "discord.js";
import { buildDuelHistory } from "../../features/mining/duelHistoryView";
import * as duelService from "../../features/mining/duelService";
import { COIN_EMOJI, MONEY_EMOJI } from "../../constants/coin";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errCode, errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";

import { displayNameOf } from "../../utils/memberRoles";
import type { DuelChar, DuelRound } from "../../features/mining/duelService";
async function handleDuelButton(client: Client, interaction: ButtonInteraction) {
  try {
    if (!interaction.isButton()) return;
    const id = interaction.customId || "";
    if (id !== "duel_history" && !id.startsWith("duel_accept_") && !id.startsWith("duel_decline_")) return;
    if (!client.duelGamesCollection) return;

    const rl = consume(interaction.user.id, "btn:duel", { windowMs: 1500, max: 1 });
    if (!rl.allowed) {
      try {
        await interaction.reply({
          content: `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`,
          flags: MessageFlags.Ephemeral,
        });
      } catch (_) {
        /* noop */
      }
      return;
    }

    if (id === "duel_history") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const history = await buildDuelHistory(client, interaction.guildId as string, interaction.user);
      return interaction.editReply({
        components: [history],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      });
    }

    // 先 ack，避免 DB / 發幣耗時超過 3 秒 token 效期
    if (!(await deferUpdateSafe(interaction))) return;

    if (id.startsWith("duel_decline_")) {
      const duelId = id.slice("duel_decline_".length);
      const res = await duelService.declineDuel(client, {
        duelId,
        byUserId: interaction.user.id,
      });
      if (!res.ok) {
        if (res.reason === "not_participant") {
          return interaction.followUp({
            content: "🚫 只有決鬥雙方可以取消這場決鬥。",
            flags: MessageFlags.Ephemeral,
          });
        }
        return interaction.followUp({
          content: "⚔️ 這場決鬥已經結束或不存在了。",
          flags: MessageFlags.Ephemeral,
        });
      }

      const cancelledBySelf = res.byUserId === res.duel.challenger_id;
      const container = new ContainerBuilder()
        .setAccentColor(0x95a5a6)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `# ⚔️ 決鬥取消\n` +
              (cancelledBySelf
                ? `<@${res.duel.challenger_id}> 取消了對 <@${res.duel.opponent_id}> 的決鬥，賭注已退回。`
                : `<@${res.duel.opponent_id}> 拒絕了 <@${res.duel.challenger_id}> 的決鬥，賭注已退回。`),
          ),
        );
      await interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
      });
      trackSuccess("duel-decline");
      return;
    }

    // 接受
    const duelId = id.slice("duel_accept_".length);
    const res = await duelService.acceptDuel(client, {
      duelId,
      opponentId: interaction.user.id,
      opponentName: displayNameOf(interaction.member, interaction.user.username),
      member: interaction.member,
    });

    if (!res.ok) {
      if (res.reason === "not_opponent") {
        return interaction.followUp({
          content: "🚫 這場決鬥不是邀請你的，無法接受。",
          flags: MessageFlags.Ephemeral,
        });
      }
      if (res.reason === "insufficient") {
        return interaction.followUp({
          content: `${MONEY_EMOJI} 你的餘額不足，無法接受這場決鬥（需要 ${(
            res.balance ?? 0
          ).toLocaleString()} 以上）。`,
          flags: MessageFlags.Ephemeral,
        });
      }
      if (res.reason === "expired") {
        return interaction.followUp({
          content: "⌛ 這場決鬥已逾時，賭注將自動退回。",
          flags: MessageFlags.Ephemeral,
        });
      }
      return interaction.followUp({
        content: "⚔️ 這場決鬥已經結束或不存在了。",
        flags: MessageFlags.Ephemeral,
      });
    }

    const rakeNote =
      res.rakeAmount > 0
        ? `（已扣系統手續費 ${res.rakeAmount.toLocaleString()} ${COIN_EMOJI}）`
        : "";

    const { challenger: cChar, opponent: oChar, battle } = res;
    const cId = res.duel.challenger_id;
    const oId = res.duel.opponent_id;

    const hitText = (hit: DuelRound["cHit"]) => {
      if (hit.event === "dodge") return `${hit.move}，被閃開了！`;
      if (hit.event === "crit") return `${hit.move}・會心一擊 💥 ${hit.dmg}`;
      return `${hit.move}・${hit.dmg} 傷害`;
    };
    const roundLines = battle.rounds.map((rd) => {
      const koTag =
        rd.hpC <= 0 && rd.hpO <= 0
          ? "　💥 同歸於盡！"
          : rd.hpO <= 0
            ? `　☠️ ${oChar.name} 倒下！`
            : rd.hpC <= 0
              ? `　☠️ ${cChar.name} 倒下！`
              : "";
      return (
        `**第 ${rd.r} 回合**\n` +
        `　${cChar.weaponEmoji} ${cChar.name}：${hitText(rd.cHit)}\n` +
        `　${oChar.weaponEmoji} ${oChar.name}：${hitText(rd.oHit)}\n` +
        `　❤️ ${cChar.name} ${rd.hpC}　·　${oChar.name} ${rd.hpO}${koTag}`
      );
    });

    const statLine = (char: DuelChar) =>
      `${char.weaponEmoji} ${char.name}｜❤️ 體力 **${char.hpMax}**・攻擊 **${char.atk}**・防禦 **${char.def}**・爆擊 **${Math.round((char.critRate || 0) * 100)}%**`;

    const resultHeadline = res.mutualKO
      ? `# ⚔️ 決鬥結果\n` +
        `💥 **同歸於盡！** 兩敗俱傷，接下決鬥的 <@${res.winnerId}> 拿走 **${res.pot.toLocaleString()}** ${COIN_EMOJI}！${rakeNote}\n\n`
      : `# ⚔️ 決鬥結果\n` +
        `**勝者 🏆 <@${res.winnerId}>** 贏走了 **${res.pot.toLocaleString()}** ${COIN_EMOJI}！${rakeNote}\n\n`;

    const container = new ContainerBuilder()
      .setAccentColor(res.mutualKO ? 0xe74c3c : 0xf1c40f)
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          resultHeadline + `${statLine(cChar)}\n${statLine(oChar)}`,
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `## 📜 戰報\n${roundLines.join("\n")}\n\n` +
            `🏁 剩餘體力：<@${cId}> **${battle.hpC}**　·　<@${oId}> **${battle.hpO}**`,
        ),
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "-# 攻擊力、武器防禦與爆擊率都會影響勝負；用 /合成 打造更強的武器，或吃加攻食物再開戰！",
        ),
      )
      .addActionRowComponents(
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId("duel_history")
            .setLabel("我的戰績")
            .setEmoji("📜")
            .setStyle(ButtonStyle.Secondary),
        ),
      );

    await interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    trackSuccess("duel-accept");
  } catch (error) {
    if (errCode(error) === 10062 || errCode(error) === 40060) {
      logger.warn(
        { source: "duel-button", code: errCode(error), customId: interaction.customId },
        "決鬥互動已過期或已被回應，略過"
      );
      return;
    }
    logger.error(
      {
        source: "duel-button",
        userId: interaction.user?.id,
        customId: interaction.customId,
        err: errMessage(error),
        stack: errStack(error),
      },
      "決鬥按鈕處理失敗"
    );
    trackError("duel-button", error, {
      userId: interaction.user?.id,
      customId: interaction.customId,
    });
    try {
      await interaction.followUp({
        content: "🔧 決鬥處理失敗，請呼叫舒舒！",
        flags: MessageFlags.Ephemeral,
      });
    } catch (_) {
      /* noop */
    }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["duel_accept_", "duel_decline_", "duel_history"] as const;

export = Object.assign(handleDuelButton, { customIdPrefixes });
