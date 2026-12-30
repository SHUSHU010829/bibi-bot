import { MessageFlags, type ButtonInteraction, type Client, type Interaction, type StringSelectMenuInteraction } from "discord.js";
import { festival } from "../../config";
import * as service from "../../features/festival/nianService";
import * as view from "../../features/festival/nianView";
import { disabledContainer, errorContainer, v2, v2Ephemeral } from "../../features/festival/ui";
import { errStack } from "../../utils/errorInfo";
import { consume } from "../../utils/rateLimiter";
import { deferReplySafe, deferUpdateSafe } from "../../utils/safeAck";
import logger = require("../../utils/logger");

const customIdPrefixes = ["nian_"] as const;

type NianInteraction = ButtonInteraction | StringSelectMenuInteraction;

async function runAction(client: Client, interaction: NianInteraction, action: string, night: number, extra: string) {
  const guildId = interaction.guildId as string;
  const userId = interaction.user.id;
  const actor = { guildId, userId, night };

  switch (action) {
    case "aim": {
      if (!interaction.isStringSelectMenu()) return null;
      const [gate, item] = interaction.values[0].split(":");
      return service.setAim(client, actor, gate, item);
    }
    case "check":
      return interaction.isStringSelectMenu() ? service.check(client, actor, interaction.values[0]) : null;
    case "watch":
    case "repair":
      return service.setSupport(client, actor, action);
    case "add":
      return service.addThrow(client, actor, extra);
    default:
      return null;
  }
}

async function shareClue(client: Client, interaction: NianInteraction, night: number) {
  const guildId = interaction.guildId as string;
  const userId = interaction.user.id;
  const action = await service.getAction(client, guildId, night, userId);
  if (!action || !(await service.markShared(client, { guildId, userId, night }))) return;
  await interaction.followUp({
    content: `🗣️ <@${userId}> 的線索（第 ${night} 晚）：「${view.clueText(action.clue)}」`,
    allowedMentions: { parse: [] },
  });
}

async function handleNian(client: Client, interaction: Interaction) {
  if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;
  if (!interaction.customId.startsWith("nian_") || !interaction.guildId) return;

  if (!festival.enabled) {
    await interaction.reply(v2Ephemeral(disabledContainer())).catch(() => {});
    return;
  }

  const rl = consume(interaction.user.id, "btn:nian", { windowMs: 800, max: 1 });
  if (!rl.allowed) {
    await interaction
      .reply({ content: "⏳ 按太快了，等一下再試。", flags: MessageFlags.Ephemeral })
      .catch(() => {});
    return;
  }

  const [, action, nightRaw, ...rest] = interaction.customId.split("_");
  const { guildId } = interaction;
  const userId = interaction.user.id;
  try {
    // 公告上的按鈕任何人都能按，各自開自己的面板
    if (action === "open") {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      await interaction.editReply(v2(await view.panel(client, guildId, userId)));
      return;
    }

    if (!(await deferUpdateSafe(interaction))) return;
    const night = Number(nightRaw);
    const current = service.currentNight();
    if (action === "join" && current === night) await service.join(client, guildId, night, userId);
    else if (action === "share") await shareClue(client, interaction, night);
    else {
      const res = await runAction(client, interaction, action, night, rest.join("_"));
      if (res && !res.ok) await interaction.followUp(v2Ephemeral(view.failContainer(res)));
    }
    await interaction.editReply(v2(await view.panel(client, guildId, userId)));
  } catch (e) {
    logger.error(`年獸按鈕 ${interaction.customId}：\n${errStack(e) || e}`);
    await interaction
      .followUp(v2Ephemeral(errorContainer("出了點問題", "這次操作沒有完成。", "稍等一下再試，還是不行請告訴舒舒。")))
      .catch(() => {});
  }
}

export = Object.assign(handleNian, { customIdPrefixes });
