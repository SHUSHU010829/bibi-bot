// 我請客按鈕與桌名視窗（customId = feast_<ownerId|0>_<action>_<arg>）
import { MessageFlags, PermissionFlagsBits } from "discord.js";
import type { ButtonInteraction, Client, ModalSubmitInteraction } from "discord.js";

import { isFeastLive } from "../../features/feast/access";
import * as service from "../../features/feast/feastService";
import { editTable } from "../../features/feast/feastMessage";
import * as view from "../../features/feast/feastView";
import { errorContainer, v2, v2Ephemeral } from "../../features/town/uiCommon";
import type { FeastDoc } from "../../types/db";
import { consume } from "../../utils/rateLimiter";
import { deferReplySafe, deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const NO_PING = { parse: [] as never[] };
const problem = (p: service.Problem) => errorContainer(p.title, p.detail, p.hint);
const quiet = <T extends object>(payload: T) => ({ ...payload, allowedMentions: NO_PING });

async function handleFeast(client: Client, interaction: ButtonInteraction | ModalSubmitInteraction) {
  if (!interaction.isButton() && !interaction.isModalSubmit()) return;
  if (!interaction.customId.startsWith(view.FEAST_PREFIX)) return;
  const [ownerId, action, arg] = interaction.customId.slice(view.FEAST_PREFIX.length).split("_");
  if (ownerId !== view.ANYONE && interaction.user.id !== ownerId) {
    return interaction.reply(v2Ephemeral(errorContainer("這不是你的面板", "只有開這個面板的人能按。", "用 /活動 請客 開自己的。")));
  }
  if (!isFeastLive()) return interaction.reply(v2Ephemeral(view.notOpenYet()));
  if (!consume(interaction.user.id, "btn:feast", { windowMs: 1000, max: 1 }).allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }

  const actor: service.Actor = {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    username: interaction.user.username,
    member: interaction.member,
  };
  const announceServed = async ({ doc, servings }: { doc: FeastDoc; servings: service.Serving[] }) => {
    const served = view.buildServed(doc, servings);
    if (served) await interaction.followUp(quiet(v2(served))).catch(() => {});
  };

  try {
    if (action === "name" && interaction.isButton()) {
      const tier = service.tierOf(arg);
      if (tier) await interaction.showModal(view.buildNameModal(ownerId, tier));
      return;
    }

    if (action === "add") {
      if (!(await deferReplySafe(interaction, { flags: MessageFlags.Ephemeral }))) return;
      const checked = await service.checkUpgrade(client, actor.guildId, arg);
      if (!checked.ok) return await interaction.editReply(v2(problem(checked.problem)));
      const { doc, target: next } = checked;
      const { balance } = await service.getOverview(client, actor);
      if (balance < next.cost) {
        const detail = `加菜要 ${next.cost.toLocaleString()}，你有 ${balance.toLocaleString()}，還差 ${(next.cost - balance).toLocaleString()}。`;
        return await interaction.editReply(v2(errorContainer("逼幣不夠", detail, "直接入座也能吃，不用花錢。")));
      }
      return await interaction.editReply(v2(view.buildUpgradeConfirm(actor.userId, doc, balance)));
    }

    if (!(await deferUpdateSafe(interaction))) return;

    if (action === "sit") {
      const result = await service.sit(client, actor, arg);
      if (!result.ok) return await interaction.followUp(v2Ephemeral(problem(result.problem)));
      await interaction.editReply(quiet(v2(view.buildTable(result.doc))));
      await interaction.followUp(v2Ephemeral(view.buildSeated(actor.userId, result.doc, result.servings)));
      return await announceServed(result);
    }

    if (action === "addok") {
      const result = await service.upgrade(client, actor, arg);
      if (!result.ok) return await interaction.editReply(v2(problem(result.problem)));
      const { doc } = result;
      await interaction.editReply(v2(view.buildUpgraded(doc)));
      await editTable(client, doc);
      return await announceServed(result);
    }

    if (action === "panel") {
      return await interaction.editReply(quiet(v2(view.buildPanel(ownerId, await service.getOverview(client, actor)))));
    }

    if (action === "pick") {
      const tier = service.tierOf(arg);
      if (!tier) return;
      const { balance } = await service.getOverview(client, actor);
      return await interaction.editReply(v2(view.buildOpenConfirm(ownerId, tier, balance)));
    }

    if (action === "open") {
      // 互動回覆在看不到的頻道也貼得出去，但之後改不了那則訊息
      if (!interaction.appPermissions?.has(PermissionFlagsBits.ViewChannel)) {
        return await interaction.editReply(
          v2(errorContainer("沒辦法在這裡開席", "逼逼看不到這個頻道，之後沒辦法更新入座名單。你沒有花到錢。", "換一個頻道再開。")),
        );
      }
      const tableName = interaction.isModalSubmit() ? interaction.fields.getTextInputValue("table") : undefined;
      const result = await service.open(
        client,
        actor,
        { tierId: arg, tableName, channelId: interaction.channelId as string },
        async (doc) => (await interaction.followUp(quiet(v2(view.buildTable(doc))))).id,
      );
      return await interaction.editReply(v2(result.ok ? view.buildOpened(result.doc) : problem(result.problem)));
    }
  } catch (error) {
    logger.error(`handleFeast ${action}:\n${errStack(error)}`);
    const payload = v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "用 /活動 請客 看目前有哪幾桌。"));
    await (interaction.deferred || interaction.replied ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
  }
}

handleFeast.customIdPrefixes = [view.FEAST_PREFIX];

export = handleFeast;
