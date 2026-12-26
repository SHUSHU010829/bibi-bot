// 盜賊系統按鈕：
//   theft_hunt_<wantedUserId>  任何人可點 → 追捕該通緝犯（公開結果）
//   theft_surrender            點的人要自首 → 先私人確認（保釋金扣了拿不回來）
//   theft_surrender_confirm    確認自首
//   theft_noto_<ownerId>       查看自己的惡名與戰績（owner 限定）
//   theft_bank_<ownerId>       存款捷徑提示（owner 限定）
import {
  ContainerBuilder,
  TextDisplayBuilder,
  MessageFlags
} from "discord.js";
import * as theftService from "../../features/theft/theftService";
import * as theftProfile from "../../features/theft/theftProfile";
import {
  errorContainer,
  surrenderConfirmContainer,
  surrenderDeniedContainer,
  huntResultContainer,
  broadcast,
  fleeChaseContainer,
  fleeOutcomeContainer,
  wantedAnnounceContainer,
  bountyAnnounceContainer,
  reportCatchContainer,
  reportCatchBroadcast,
  reportGiveupContainer,
  reportSelfHeistContainer,
  reportSelfHeistBroadcast,
  reportRecruitContainer,
  reportGambleContainer,
  reportGambleBroadcast,
  reportGambleSkipContainer,
  reportMisidContainer,
  reportMisidBroadcast
} from "../../features/theft/theftView";
import * as theftBoard from "../../features/theft/theftBoard";
import { COIN_EMOJI } from "../../constants/coin";
import logger = require("../../utils/logger");
import { consume } from "../../utils/rateLimiter";
import { errCode, errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, ChatInputCommandInteraction, Client, SendableChannels } from "discord.js";
import surrender = require("../../commands/economy/surrender");

import { displayNameOf } from "../../utils/memberRoles";

// 失敗訊息表：標題、說明、提示（沒有提示的那一欄寫 null）
type ErrorLines = [string, string, string | null];
async function handleTheftButton(client: Client, interaction: ButtonInteraction) {
  try {
    if (!interaction.isButton()) return;
    const id = interaction.customId || "";
    if (!id.startsWith("theft_")) return;
    if (!client.wantedListCollection) return;

    const rl = consume(interaction.user.id, "btn:theft", { windowMs: 1500, max: 1 });
    if (!rl.allowed) {
      return interaction
        .reply({
          content: `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`,
          flags: MessageFlags.Ephemeral,
        })
        .catch(() => {});
    }

    if (id === "theft_surrender") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const quote = await theftService.previewSurrender(client, {
        guildId: interaction.guildId as string,
        userId: interaction.user.id,
      });
      return interaction.editReply({
        components: [quote.ok ? surrenderConfirmContainer(quote) : surrenderDeniedContainer(quote)],
        flags: MessageFlags.IsComponentsV2,
      });
    }
    if (id === "theft_surrender_confirm") {
      return surrender.run(client, interaction as unknown as ChatInputCommandInteraction);
    }

    // ── 追捕（公開）──
    if (id.startsWith("theft_hunt_")) {
      const wantedUserId = id.slice("theft_hunt_".length);
      // 先私人 defer；追捕結果（成功 / 失敗）皆公開推到通緝廣播頻道
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const result = await theftService.huntWanted(client, {
        guildId: interaction.guildId as string,
        hunterId: interaction.user.id,
        hunterName: displayNameOf(interaction.member, interaction.user.username),
        wantedUserId,
        member: interaction.member,
      });
      if (!result.ok) {
        const cdEpoch = "readyAt" in result ? Math.floor(result.readyAt / 1000) : 0;
        const map: Record<string, ErrorLines> = {
          self: ["🪞 不能追捕自己", "要自首請按通緝榜上的「自首」。", null],
          not_wanted: ["🕊️ 對方已不在逃", "這名通緝犯已被處理或自首了。", "刷新 /通緝榜 看看還有誰。"],
          daily_limit: [
            "🕵️ 今日追捕次數已用完",
            `你今天已追捕 ${"todayCount" in result ? result.todayCount : 0}/${
              "dailyLimit" in result ? result.dailyLimit : 0
            } 次。`,
            "明天（台灣時間 00:00）重置。",
          ],
          hunt_cooldown: [
            "🫥 他躲起來了",
            `這名通緝犯剛甩開一次追捕，正躲風頭。可再次追捕：<t:${cdEpoch}:R>`,
            "等他探頭出來，或先去 /通緝榜 抓別人。",
          ],
          already_failed: [
            "🙅 你已經追丟過他了",
            "你這次通緝期間已追捕他失敗，機會用掉了。",
            "讓其他人去抓，或等他下次再犯。",
          ],
          race: ["🌀 慢了一步", "這名通緝犯剛剛已被別人處理掉了。", "刷新 /通緝榜 看看還有誰。"],
        };
        const [t, b, h] = map[result.reason as keyof typeof map] || ["🔧 追捕失敗", "系統忙碌或未啟動。", "稍後再試。"];
        return interaction.editReply({
          components: [errorContainer(t, b, h)],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      const resultContainer = huntResultContainer(result, interaction.user.id, wantedUserId);
      theftBoard.refresh(client, interaction.guildId).catch(() => {});
      // 追捕結果（逮捕成功 / 讓他跑了）都公開推到通緝廣播頻道，不再私訊複製一份給玩家
      const announced = await broadcast(client, interaction.guildId, resultContainer);
      if (announced) {
        return interaction.deleteReply().catch(() => {});
      }
      return interaction.editReply({
        components: [resultContainer],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    // ── 報案後強制決鬥（owner 限定）──
    if (id.startsWith("theft_revenge_")) {
      const [victimId, culpritId] = id.slice("theft_revenge_".length).split("_");
      if (interaction.user.id !== victimId) {
        return interaction.reply({ content: "🚫 這不是你的按鈕！", flags: MessageFlags.Ephemeral });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const result = await theftService.revengeDuel(client, {
        guildId: interaction.guildId as string,
        victimId,
        victimName: displayNameOf(interaction.member, interaction.user.username),
        culpritId,
        member: interaction.member,
      });
      if (!result.ok) {
        const map: Record<string, ErrorLines> = {
          self: ["🪞 不能打自己", "選錯對象了。", null],
          already_done: ["🗡️ 你已經找他算過帳了", "每個兇手只能強制決鬥一次。", "去 /通緝榜 或找別人吧。"],
          no_case: ["🕊️ 查無此帳", "近期沒有他偷你的紀錄可討。", null],
        };
        const [t, b, h] = map[result.reason as keyof typeof map] || ["🔧 決鬥失敗", "系統忙碌或未啟動。", "稍後再試。"];
        return interaction.editReply({
          components: [errorContainer(t, b, h)],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      const container = result.win
        ? new ContainerBuilder()
            .setAccentColor(0xf1c40f)
            .addTextDisplayComponents(
              new TextDisplayBuilder().setContent(
                `# 🗡️ 討回公道！\n你打贏了 <@${culpritId}>，` +
                  (result.recover > 0
                    ? `討回 **${result.recover.toLocaleString()}** ${COIN_EMOJI}！`
                    : "但他錢包空空，一毛也沒討到 😮‍💨") +
                  `\n\n攻擊力 ${result.victimAtk} vs ${result.culpritAtk}`
              )
            )
        : new ContainerBuilder()
            .setAccentColor(0x95a5a6)
            .addTextDisplayComponents(
              new TextDisplayBuilder().setContent(
                `# 💔 討不回來\n你輸給了 <@${culpritId}>，這筆帳只能算了。\n\n攻擊力 ${result.victimAtk} vs ${result.culpritAtk}`
              )
            );
      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    }

    // ── 報案後放過兇手（owner 限定）──
    if (id.startsWith("theft_forgive_")) {
      const [victimId, culpritId] = id.slice("theft_forgive_".length).split("_");
      if (interaction.user.id !== victimId) {
        return interaction.reply({ content: "🚫 這不是你的按鈕！", flags: MessageFlags.Ephemeral });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const result = await theftService.forgiveCulprit(client, {
        guildId: interaction.guildId as string,
        victimId,
        culpritId,
      });
      if (!result.ok) {
        const map: Record<string, ErrorLines> = {
          self: ["🪞 不能放過自己", "選錯對象了。", null],
          already_done: ["🕊️ 這筆帳已經結清", "你已經決鬥或放過他了。", "去 /通緝榜 或找別人吧。"],
          no_case: ["🕊️ 查無此帳", "近期沒有他偷你的紀錄可勾銷。", null],
        };
        const [t, b, h] = map[result.reason as keyof typeof map] || ["🔧 操作失敗", "系統忙碌或未啟動。", "稍後再試。"];
        return interaction.editReply({
          components: [errorContainer(t, b, h)],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      const container = new ContainerBuilder()
        .setAccentColor(0x2ecc71)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `# 🕊️ 你放過了 <@${culpritId}>\n這筆帳一筆勾銷，之後報案不會再列出他。`
          )
        );
      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    }

    // ── 報案後懸賞通緝（owner 限定）──
    if (id.startsWith("theft_bounty_")) {
      const [victimId, culpritId] = id.slice("theft_bounty_".length).split("_");
      if (interaction.user.id !== victimId) {
        return interaction.reply({ content: "🚫 這不是你的按鈕！", flags: MessageFlags.Ephemeral });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const culpritName = await interaction.guild?.members
        .fetch(culpritId)
        .then((m) => m?.displayName)
        .catch(() => null);
      const result = await theftService.placeBounty(client, {
        guildId: interaction.guildId as string,
        victimId,
        victimName: displayNameOf(interaction.member, interaction.user.username),
        culpritId,
        culpritName,
      });
      if (!result.ok) {
        const shortfall = result.reason === "insufficient" ? result : null;
        const map: Record<string, ErrorLines> = {
          self: ["🪞 不能懸賞自己", "選錯對象了。", null],
          already_done: ["🎯 這筆帳已經處理過", "你已經對他決鬥 / 放過 / 懸賞了。", "去 /通緝榜 或找別人吧。"],
          no_case: ["🕊️ 查無此帳", "近期沒有他成功偷你的紀錄可懸賞。", null],
          already_wanted: [
            "🚨 他已經在通緝榜上了",
            "這名兇手目前正被通緝或在逃，不用再花錢掛。",
            "直接去 /通緝榜 點「追捕」抓他。",
          ],
          insufficient: [
            "💸 懸賞金不足",
            `掛懸賞需要 **${(shortfall?.need ?? 0).toLocaleString()}** ${COIN_EMOJI}，你只有 **${(shortfall?.have ?? 0).toLocaleString()}**。`,
            "先賺點錢，或改用強制決鬥。",
          ],
        };
        const [t, b, h] = map[result.reason as keyof typeof map] || ["🔧 懸賞失敗", "系統忙碌或未啟動。", "稍後再試。"];
        return interaction.editReply({
          components: [errorContainer(t, b, h)],
          flags: MessageFlags.IsComponentsV2,
        });
      }
      const announce = bountyAnnounceContainer(victimId, culpritId, result.bounty, result.expiresAt);
      theftBoard.refresh(client, interaction.guildId).catch(() => {});
      const broadcasted = await broadcast(client, interaction.guildId, announce);
      if (!broadcasted) {
        await (interaction.channel as SendableChannels | null)
          ?.send({ components: [announce], flags: MessageFlags.IsComponentsV2 })
          .catch(() => {});
      }
      const confirm = new ContainerBuilder()
        .setAccentColor(0x3498db)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `# 🎯 懸賞已發出\n你花 **${result.bounty.toLocaleString()}** ${COIN_EMOJI} 把 <@${culpritId}> 掛上通緝榜，全服都能追捕他了。`
          )
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            "-# 他被抓到你會拿回贖罪金分成；他逃掉或撐到時效，賞金就進治安基金。"
          )
        );
      return interaction.editReply({ components: [confirm], flags: MessageFlags.IsComponentsV2 });
    }

    // ── 報案壞事件的二選一（owner 限定，同一則 ephemeral update）──
    if (id.startsWith("theft_ev_")) {
      // theft_ev_<action>_<ownerId>_<event>_<amount>
      const [action, ownerId, event, amtStr] = id.slice("theft_ev_".length).split("_");
      if (interaction.user.id !== ownerId) {
        return interaction.reply({ content: "🚫 這不是你的委託！", flags: MessageFlags.Ephemeral });
      }
      const amount = parseInt(amtStr, 10) || 0;
      const base = {
        guildId: interaction.guildId as string,
        userId: ownerId,
        username: displayNameOf(interaction.member, interaction.user.username),
      };
      const V2 = MessageFlags.IsComponentsV2;
      const show = (container: ContainerBuilder) => interaction.update({ components: [container], flags: V2 });

      if (action === "giveup") return show(reportGiveupContainer(event));

      if (action === "catch") {
        const result = await theftService.catchDetective(client, { ...base, recoverable: amount });
        if (!result.ok) return show(errorContainer("🔧 追捕失敗", "系統忙碌或未啟動。", "稍後再試。"));
        await show(reportCatchContainer(event, result));
        broadcast(client, interaction.guildId, reportCatchBroadcast(event, ownerId, result)).catch(() => {});
        return;
      }
      if (action === "shreport") {
        const result = await theftService.selfHeistReport(client, { ...base, fee: amount });
        if (!result.ok) return show(errorContainer("🔧 操作失敗", "系統忙碌或未啟動。", "稍後再試。"));
        await show(reportSelfHeistContainer(result));
        broadcast(client, interaction.guildId, reportSelfHeistBroadcast(ownerId, result)).catch(() => {});
        return;
      }
      if (action === "shrecruit") {
        await theftService.recruitInsider(client, { guildId: interaction.guildId as string, userId: ownerId });
        return show(reportRecruitContainer());
      }
      if (action === "bet") {
        const result = await theftService.gambleBet(client, { ...base, fee: amount });
        if (!result.ok) return show(errorContainer("🔧 操作失敗", "系統忙碌或未啟動。", "稍後再試。"));
        await show(reportGambleContainer(result));
        broadcast(client, interaction.guildId, reportGambleBroadcast(ownerId, result)).catch(() => {});
        return;
      }
      if (action === "betskip") {
        const result = await theftService.gambleSkip(client, { ...base, fee: amount });
        if (!result.ok) return show(errorContainer("🔧 操作失敗", "系統忙碌或未啟動。", "稍後再試。"));
        return show(reportGambleSkipContainer(result));
      }
      if (action === "frame" || action === "apolo") {
        const result = await theftService.misidAct(client, {
          ...base,
          fee: amount,
          kind: action === "frame" ? "frame" : "apologize",
        });
        if (!result.ok) return show(errorContainer("🔧 操作失敗", "系統忙碌或未啟動。", "稍後再試。"));
        await show(reportMisidContainer(result));
        broadcast(client, interaction.guildId, reportMisidBroadcast(ownerId, result)).catch(() => {});
        return;
      }
      return;
    }

    // ── 失風追逃小遊戲（owner 限定，同一則訊息 update 推進）──
    if (id.startsWith("theft_flee_")) {
      // theft_flee_<ownerId>_<token>_<routeKey>
      const rest = id.slice("theft_flee_".length);
      const firstUnderscore = rest.indexOf("_");
      const ownerId = rest.slice(0, firstUnderscore);
      const afterOwner = rest.slice(firstUnderscore + 1);
      const lastUnderscore = afterOwner.lastIndexOf("_");
      const token = afterOwner.slice(0, lastUnderscore);
      const routeKey = afterOwner.slice(lastUnderscore + 1);

      if (interaction.user.id !== ownerId) {
        return interaction.reply({ content: "🚫 這不是你的逃亡！", flags: MessageFlags.Ephemeral });
      }

      const result = await theftService.fleeStep(client, {
        guildId: interaction.guildId as string,
        userId: ownerId,
        username: displayNameOf(interaction.member, interaction.user.username),
        token,
        routeKey,
      });

      if (!result.ok) {
        return interaction.update({
          components: [
            errorContainer(
              "🌀 這局已結束或過期",
              "這場逃亡已經結算或逾時了。",
              "看看 /通緝榜 目前的狀態。"
            ),
          ],
          flags: MessageFlags.IsComponentsV2,
        });
      }

      // 尚未結束 → 換下一關（新 token）
      if (result.outcome === "advance") {
        return interaction.update({
          components: [fleeChaseContainer(ownerId, result.token, result.stage, result.bounty)],
          flags: MessageFlags.IsComponentsV2,
        });
      }

      // 終局
      await interaction.update({
        components: [fleeOutcomeContainer(result)],
        flags: MessageFlags.IsComponentsV2,
      });
      // 清白脫身 → 神不知鬼不覺，不廣播；被逮 → 公開通緝令 + 刷新看板
      if (result.outcome === "caught") {
        const announce = wantedAnnounceContainer(ownerId, result.bounty, result.expiresAt);
        const broadcasted = await broadcast(client, interaction.guildId, announce);
        if (!broadcasted) {
          await (interaction.channel as SendableChannels | null)
            ?.send({ components: [announce], flags: MessageFlags.IsComponentsV2 })
            .catch(() => {});
        }
        theftBoard.refresh(client, interaction.guildId).catch(() => {});
      }
      return;
    }

    // ── 查看惡名 / 存款捷徑（owner 限定）──
    const isNoto = id.startsWith("theft_noto_");
    const isBank = id.startsWith("theft_bank_");
    if (isNoto || isBank) {
      const ownerId = id.slice((isNoto ? "theft_noto_" : "theft_bank_").length);
      if (interaction.user.id !== ownerId) {
        return interaction.reply({
          content: "🚫 這不是你的按鈕！",
          flags: MessageFlags.Ephemeral,
        });
      }

      if (isBank) {
        return interaction.reply({
          content: `💰 用 \`/銀行 定存\` 把贓款鎖進定存，就偷不走了！`,
          flags: MessageFlags.Ephemeral,
        });
      }

      const prof = await theftProfile.getOrCreate(client, ownerId, interaction.guildId as string);
      const wanted = await theftService.activeWanted(client, ownerId, interaction.guildId as string);
      const container = new ContainerBuilder()
        .setAccentColor(0x8e44ad)
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `# 🥷 你的盜賊檔案\n` +
              `惡名：**${prof.notoriety_effective || 0}**\n` +
              `得手 ${prof.steal_success || 0} 次　失手 ${prof.steal_fail || 0} 次\n` +
              `追捕成功 ${prof.hunt_success || 0} 次　累積贓款 ${(prof.lifetime_stolen || 0).toLocaleString()} ${COIN_EMOJI}` +
              (wanted
                ? `\n\n🚨 你目前通緝中，賞金 **${wanted.bounty.toLocaleString()}** ${COIN_EMOJI}`
                : "")
          )
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent("-# 沒偷竊的日子惡名會自然下降。")
        );
      return interaction.reply({
        components: [container],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      });
    }
  } catch (error) {
    if (errCode(error) === 10062 || errCode(error) === 40060) return;
    logger.error(
      {
        source: "theft-button",
        userId: interaction.user?.id,
        customId: interaction.customId,
        err: errMessage(error),
        stack: errStack(error),
      },
      "盜賊按鈕處理失敗"
    );
    try {
      if (interaction.deferred) {
        await interaction.editReply("🔧 處理失敗，請呼叫舒舒！");
      } else {
        await interaction.reply({
          content: "🔧 處理失敗，請呼叫舒舒！",
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (_) {
      /* noop */
    }
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["theft_"] as const;

export = Object.assign(handleTheftButton, { customIdPrefixes });
