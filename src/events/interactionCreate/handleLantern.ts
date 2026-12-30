import {
  MessageFlags,
  type ButtonInteraction,
  type Client,
  type Interaction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { festival } from "../../config";
import * as clock from "../../features/festival/clock";
import { isEligible } from "../../features/festival/eligibility";
import * as rules from "../../features/festival/lanternRules";
import * as runner from "../../features/festival/lanternRunner";
import * as service from "../../features/festival/lanternService";
import * as view from "../../features/festival/lanternView";
import { disabledContainer, errorContainer, v2, v2Ephemeral } from "../../features/festival/ui";
import { errStack } from "../../utils/errorInfo";
import { consume } from "../../utils/rateLimiter";
import { deferReplySafe, deferUpdateSafe } from "../../utils/safeAck";
import logger = require("../../utils/logger");

const customIdPrefixes = ["lantern_"] as const;

type LanternInteraction = ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction;

async function lanternDetail(client: Client, guildId: string, no: number, userId: string, note = "") {
  const lantern = await service.getLantern(client, guildId, no);
  return lantern && service.isLive(lantern) ? view.detail(lantern, userId, note) : view.goneContainer();
}

async function submitHang(client: Client, interaction: ModalSubmitInteraction, guildId: string) {
  const draft = {
    question: interaction.fields.getTextInputValue("question"),
    answer: interaction.fields.getTextInputValue("answer"),
  };
  const res = await service.hang(client, { guildId, userId: interaction.user.id, ...draft });
  if (!res.ok) {
    await interaction.followUp(v2Ephemeral(view.hangFailContainer(res, draft)));
    return;
  }
  await runner.publish(client, res.lantern);
  await interaction.editReply(v2(await view.panel(client, guildId, interaction.user.id)));
}

async function submitGuess(client: Client, interaction: ModalSubmitInteraction, guildId: string, no: number) {
  const userId = interaction.user.id;
  const res = await service.guess(client, {
    guildId,
    userId,
    no,
    answer: interaction.fields.getTextInputValue("answer"),
  });
  const note = res.ok ? view.guessNote(res) : res.reason === "gone" ? "" : view.guessFailText(res.reason);
  await interaction.editReply(v2(await lanternDetail(client, guildId, no, userId, note)));
}

async function submitReport(client: Client, interaction: LanternInteraction, guildId: string, no: number) {
  const userId = interaction.user.id;
  if (!(await isEligible(client, guildId, userId, interaction.member))) {
    return lanternDetail(client, guildId, no, userId, view.reportDeniedText);
  }
  const { removed } = await service.report(client, guildId, no, userId);
  logger.warn(`[FESTIVAL] 燈謎 ${no} 被檢舉（user=${userId}）`);
  if (removed) {
    logger.warn(`[FESTIVAL] 燈謎 ${no} 檢舉達門檻，已自動下架（出題 ${removed.authorId}）`);
    await runner.refreshMessage(client, removed);
  }
  return lanternDetail(client, guildId, no, userId, "🚩 收到檢舉了，謝謝你。");
}

async function handleLantern(client: Client, interaction: Interaction) {
  if (!interaction.isButton() && !interaction.isStringSelectMenu() && !interaction.isModalSubmit()) return;
  if (!interaction.customId.startsWith("lantern_") || !interaction.guildId) return;

  if (!festival.enabled) {
    await interaction.reply(v2Ephemeral(disabledContainer())).catch(() => {});
    return;
  }

  // 送出 modal 不擋：擋掉會讓玩家打好的字不見
  const allowed =
    interaction.isModalSubmit() || consume(interaction.user.id, "btn:lantern", { windowMs: 800, max: 1 }).allowed;
  if (!allowed) {
    await interaction.reply({ content: "⏳ 按太快了，等一下再試。", flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }

  const [, action, arg] = interaction.customId.split("_");
  const { guildId } = interaction;
  const userId = interaction.user.id;
  try {
    // 開 modal 必須是第一個回應，不能先 defer
    if (interaction.isButton() && (action === "hang" || action === "guess")) {
      if (!rules.isOpenPeriod(clock.now())) await interaction.reply(v2Ephemeral(view.closedContainer()));
      else await interaction.showModal(action === "hang" ? view.hangModal() : view.guessModal(Number(arg)));
      return;
    }

    // 公告上的按鈕任何人都能按，各自開自己的畫面
    if (action === "view") {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      await interaction.editReply(v2(await lanternDetail(client, guildId, Number(arg), userId)));
      return;
    }

    if (!(await deferUpdateSafe(interaction))) return;
    if (interaction.isModalSubmit()) {
      if (action === "hangmodal") await submitHang(client, interaction, guildId);
      else if (action === "guessmodal") await submitGuess(client, interaction, guildId, Number(arg));
      return;
    }
    if (action === "pick" && interaction.isStringSelectMenu()) {
      await interaction.editReply(v2(await lanternDetail(client, guildId, Number(interaction.values[0]), userId)));
    } else if (action === "report") {
      await interaction.editReply(v2(await submitReport(client, interaction, guildId, Number(arg))));
    } else if (action === "rank") {
      await interaction.editReply(v2(await view.rankContainer(client, guildId, userId)));
    } else if (action === "page") {
      await interaction.editReply(v2(await view.panel(client, guildId, userId, Number(arg))));
    }
  } catch (e) {
    logger.error(`燈謎按鈕 ${interaction.customId}：\n${errStack(e) || e}`);
    await interaction
      .followUp(v2Ephemeral(errorContainer("出了點問題", "這次操作沒有完成。", "稍等一下再試，還是不行請告訴舒舒。")))
      .catch(() => {});
  }
}

export = Object.assign(handleLantern, { customIdPrefixes });
