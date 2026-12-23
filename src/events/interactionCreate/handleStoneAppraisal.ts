// 「🔍 找鑑定師賭石」按鈕處理器。
//
// 按鈕 customId = mining_appraise_<ownerId>_<mineTs>（見 commands/mining/mine.js）。
// 確認是本人後，付費把「剛挖到那次」的石頭逐顆開出，有機率變成別種礦。
// 單次性與「只認最新一次挖礦」由 stoneAppraisalService 用 pending_appraisal.ts 原子鎖保證。

import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags
} from "discord.js";

import { mining } from "../../config";
import { oreLabel } from "../../features/mining/oreLabel";
import { consume } from "../../utils/rateLimiter";
import { deferReplySafe } from "../../utils/safeAck";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
import mineCmd = require("../../commands/mining/mine");
import * as appraisalService from "../../features/mining/stoneAppraisalService";
import * as diamondAnnouncer from "../../features/mining/diamondAnnouncer";
import { buildOverflowConfirmView } from "../../features/mining/overflowConfirm";
import { COIN_EMOJI } from "../../constants/coin";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, Message, SendableChannels, TopLevelComponent } from "discord.js";
import type { MessageComponentNode } from "../../types/handler";

import { displayNameOf } from "../../utils/memberRoles";
import type { LooseResult } from "../../types/serviceResult";
// 結果卡片只在成功時組（失敗走上面的訊息表）
type AppraiseSuccess = Extract<Awaited<ReturnType<typeof appraisalService.appraise>>, { ok: true }>;

const APPRAISE_OVERFLOW_CONFIRM_PREFIX = "appraise_overflow_confirm_";
const APPRAISE_OVERFLOW_CANCEL_PREFIX = "appraise_overflow_cancel_";

function parseOverflowId(customId: string) {
  for (const prefix of [APPRAISE_OVERFLOW_CONFIRM_PREFIX, APPRAISE_OVERFLOW_CANCEL_PREFIX]) {
    if (customId.startsWith(prefix)) {
      const rest = customId.slice(prefix.length);
      const us = rest.lastIndexOf("_");
      if (us <= 0) return null;
      const ownerId = rest.slice(0, us);
      const ts = Number(rest.slice(us + 1));
      if (!ownerId || !Number.isFinite(ts)) return null;
      return { prefix, ownerId, ts };
    }
  }
  return null;
}

// 賭石開完後把原挖礦訊息上的「找鑑定師賭石」按鈕移掉（石頭只能賭一次，
// 留著會是失效按鈕）。回傳過濾後的 component JSON 與是否有實際移除。
function stripAppraiseButton(message: Message) {
  let changed = false;
  const components = message.components.map((top) => {
    const json = top.toJSON() as MessageComponentNode;
    if (Array.isArray(json.components)) {
      const before = json.components.length;
      json.components = json.components.filter((child: MessageComponentNode) => {
        if (child.type !== 1 || !Array.isArray(child.components)) return true;
        return !child.components.some(
          (b: MessageComponentNode) =>
            typeof b.custom_id === "string" &&
            b.custom_id.startsWith(mineCmd.APPRAISE_PREFIX),
        );
      });
      if (json.components.length !== before) changed = true;
    }
    return json;
  }) as unknown as TopLevelComponent[];
  return { changed, components };
}

async function replyEphemeral(interaction: ButtonInteraction, content: string) {
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    } else {
      await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    }
  } catch (_) {
    /* noop */
  }
}

// 賭石開出鑽石：比照挖到鑽石的全服公告
async function announceDiamond(client: Client, interaction: ButtonInteraction, qty: number) {
  if (!mining?.stoneAppraisal?.announceDiamond) return;
  await diamondAnnouncer.announceDiamond(client, {
    user: interaction.user,
    guildId: interaction.guildId as string,
    source: "appraise",
    qty,
    fallbackChannel: interaction.channel,
  });
}

async function handleStoneAppraisal(client: Client, interaction: ButtonInteraction) {
  return handleAppraisalInteraction(client, interaction);
};


async function handleAppraisalInteraction(client: Client, interaction: ButtonInteraction) {
  try {
    if (!interaction.isButton()) return;

    // 分支 1：賭石溢出折金幣的確認 / 取消
    const overflow = parseOverflowId(interaction.customId);
    if (overflow) {
      if (interaction.user.id !== overflow.ownerId) {
        return replyEphemeral(interaction, "🚫 這不是你的賭石。");
      }
      if (overflow.prefix === APPRAISE_OVERFLOW_CANCEL_PREFIX) {
        return interaction
          .update({ components: [], content: "已取消賭石。" })
          .catch(() => {});
      }
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      return await runAppraisal(client, interaction, {
        ts: overflow.ts,
        allowOverflow: true,
      });
    }

    // 分支 2：原本的賭石按鈕
    const parsed = mineCmd.parseAppraiseId?.(interaction.customId);
    if (!parsed) return;
    const { ownerId, ts } = parsed;

    const rl = consume(interaction.user.id, "btn:stoneAppraise", {
      windowMs: 2000,
      max: 1,
    });
    if (!rl.allowed) {
      await replyEphemeral(
        interaction,
        `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`
      );
      return;
    }

    // 只有本人能賭自己挖到的石頭
    if (interaction.user.id !== ownerId) {
      await replyEphemeral(
        interaction,
        "🚫 這是別人的賭石按鈕，自己 /挖礦 挖到石頭時才能找鑑定師～"
      );
      return;
    }

    if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
    await runAppraisal(client, interaction, { ts, allowOverflow: false });
  } catch (err) {
    logger.error(
      {
        source: "stone-appraise",
        customId: interaction?.customId,
        err: errMessage(err),
        stack: errStack(err),
      },
      "賭石處理失敗"
    );
    trackError("stone-appraise", err, { customId: interaction?.customId });
    await replyEphemeral(interaction, "🔧 賭石失敗，請呼叫舒舒！");
  }
};

// 賭石結果 Container（單次 / 批次賭石共用），保持顯示一致。
function buildAppraisalResultContainer(
  result: AppraiseSuccess,
  { appraiserName }: { appraiserName?: string } = {},
) {
  // 逐顆結果（數量大時只列前幾顆，其餘以總表呈現，避免訊息過長）
  const MAX_ROLL_LINES = 30;
  const shownRolls = result.rolls.slice(0, MAX_ROLL_LINES);
  const lines = shownRolls.map((r, i) =>
    r ? `${i + 1}. ✨ 開出 ${oreLabel(r.ore)} ×${r.qty}` : `${i + 1}. 💥 碎掉了…`
  );
  if (result.rolls.length > MAX_ROLL_LINES) {
    lines.push(`-# …另外 ${result.rolls.length - MAX_ROLL_LINES} 顆，結果併入下方「開出」總表`);
  }

  const gainEntries = Object.entries(result.winnings);
  const gainSummary = gainEntries.length
    ? gainEntries.map(([ore, q]) => `${oreLabel(ore)} ×${q}`).join("、")
    : "什麼都沒開出來…";

  const allBust = gainEntries.length === 0;
  const accent = result.gainedDiamond ? 0xff6ec7 : allBust ? 0x95a5a6 : 0xf1c40f;
  const qualityTag = result.synthetic
    ? result.quality === "high"
      ? "（優質賭石・碎石合成觸發）"
      : "（劣質賭石・碎石合成觸發）"
    : "";
  const title = result.gainedDiamond
    ? `💎 賭石開出鑽石！${qualityTag}`
    : allBust
      ? `💥 賭石結果${qualityTag}`
      : `🔍 賭石結果${qualityTag}`;

  const investedLine = result.synthetic
    ? `合成觸發、無實體石頭，鑑定費 **${result.fee.toLocaleString()}** ${COIN_EMOJI}`
    : `投入 **🪨 石頭 ×${result.count}**，鑑定費 **${result.fee.toLocaleString()}** ${COIN_EMOJI}`;

  const container = new ContainerBuilder()
    .setAccentColor(accent)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# ${title}\n${investedLine}`),
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join("\n")))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**開出**\n${gainSummary}`),
    );

  if (result.overflowCoins > 0) {
    const foldedSummary = Object.entries(result.foldedWinnings || {})
      .map(([ore, q]) => `${oreLabel(ore)} ×${q}`)
      .join("、");
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `🎒 背包放不下：${foldedSummary} → 折成 **+${result.overflowCoins.toLocaleString()}** ${COIN_EMOJI}`,
      ),
    );
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `**目前餘額**\n${(result.balanceAfter || 0).toLocaleString()} ${COIN_EMOJI}`,
    ),
  );

  if (appraiserName) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# 🔍 ${appraiserName} 的賭石結果`),
    );
  }
  return container;
}

async function runAppraisal(client: Client, interaction: ButtonInteraction, { ts, allowOverflow }: { ts: number; allowOverflow: boolean }) {
  try {
    const result = await appraisalService.appraise(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      member: interaction.member,
      username: interaction.user.username,
      ts,
      allowOverflow,
    });

    if (!result.ok) {
      if (result.reason === "backpack_full") {
        const confirm = buildOverflowConfirmView({
          title: "背包快滿，無法完整收下開出的礦",
          body: "繼續的話，會優先把高價的礦放進背包，放不下的低價礦改折成金幣入帳。",
          used: result.used,
          cap: result.cap,
          confirmCustomId: `${APPRAISE_OVERFLOW_CONFIRM_PREFIX}${interaction.user.id}_${ts}`,
          cancelCustomId: `${APPRAISE_OVERFLOW_CANCEL_PREFIX}${interaction.user.id}_${ts}`,
          confirmLabel: "繼續賭石（溢出折金幣）",
        });
        await interaction.editReply({
          components: [confirm],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
        return;
      }
      const messages = {
        disabled: "🔧 賭石系統尚未啟動！",
        no_pending:
          "⛏️ 鑑定師只看「剛挖到」的石頭。先 /挖礦 挖到石頭，再立刻找他賭一把！",
        stale:
          "⌛ 這是先前那次挖礦的按鈕，鑑定師只認你最新一次挖到的石頭。",
        expired: "⌛ 鑑定師等不及先走了，下次剛挖到石頭時手腳快一點！",
        no_stone: "🪨 你的背包沒有足夠的石頭可以賭了。",
        no_coins: `${COIN_EMOJI} 金幣不足！這次鑑定要 ${("fee" in result ? result.fee : 0).toLocaleString()}，你只有 ${("balance" in result ? result.balance : 0).toLocaleString()}。`,
        charge_failed: "🔧 扣款失敗，已取消這次賭石，請稍後再試。",
      };
      await replyEphemeral(
        interaction,
        messages[result.reason] || "🔧 賭石失敗，請稍後再試。"
      );
      return;
    }

    const appraiserName = displayNameOf(interaction.member, interaction.user.username);
    const container = buildAppraisalResultContainer(result, { appraiserName });

    // 賭石結果改為公開訊息（行動類）。
    // 注意：ephemeral defer 之後的 followUp 會被 Discord 強制沿用 ephemeral，
    // 無法靠拿掉 flag 變公開；改用 channel.send 直接送一則正常公開訊息，
    // 再把 ephemeral 的等待訊息收掉。
    const publicTarget = interaction.channel as SendableChannels | null;
    if (publicTarget?.send) {
      await publicTarget.send({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
      });
      await interaction.deleteReply().catch(() => {});
    } else {
      await interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // 石頭已賭掉，把原挖礦訊息上的賭石按鈕收掉，避免重複點到失效按鈕。
    if (interaction.message?.components?.length) {
      const { changed, components } = stripAppraiseButton(interaction.message);
      if (changed) {
        await interaction.message
          .edit({ components, flags: MessageFlags.IsComponentsV2 })
          .catch(() => {});
      }
    }

    if (result.gainedDiamond) {
      await announceDiamond(client, interaction, result.winnings?.diamond || 1).catch(() => {});
    }

    trackSuccess("stone-appraise");
  } catch (err) {
    logger.error(
      {
        source: "stone-appraise",
        customId: interaction?.customId,
        err: errMessage(err),
        stack: errStack(err),
      },
      "賭石處理失敗"
    );
    trackError("stone-appraise", err, { customId: interaction?.customId });
    await replyEphemeral(interaction, "🔧 賭石失敗，請呼叫舒舒！");
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [
  APPRAISE_OVERFLOW_CONFIRM_PREFIX, APPRAISE_OVERFLOW_CANCEL_PREFIX, mineCmd.APPRAISE_PREFIX,
] as const;

export = Object.assign(handleStoneAppraisal, {
  customIdPrefixes,
  buildAppraisalResultContainer,
});
