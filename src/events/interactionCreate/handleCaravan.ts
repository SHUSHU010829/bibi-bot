// 商隊按鈕與選單（customId = caravan_<ownerId|0>_<action>）和身分選擇（townrole_<ownerId>_<role>）。
import { MessageFlags } from "discord.js";
import type { ButtonInteraction, Client, StringSelectMenuInteraction } from "discord.js";

import { canUseTown } from "../../features/town/access";
import * as caravan from "../../features/town/caravan/caravanService";
import { feeOf } from "../../features/town/caravan/settlement";
import {
  CARAVAN_PREFIX,
  buildAnnouncement,
  buildCreateConfirm,
  buildList,
  buildRoleView,
} from "../../features/town/caravan/caravanView";
import * as roles from "../../features/town/roles";
import * as jobService from "../../features/town/jobs/jobService";
import { unlocks } from "../../features/town/unlocks";
import { town } from "../../config";
import { errorContainer, notOpenContainer, v2, v2Ephemeral } from "../../features/town/uiCommon";
import type { TownRole } from "../../types/db";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const ROLE_PREFIX = "townrole_";
const NO_PING = { parse: [] as never[] };
const problemView = (p: caravan.Problem) => v2Ephemeral(errorContainer(p.title, p.detail, p.hint));

async function handleCaravan(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;
  const isRole = interaction.customId.startsWith(ROLE_PREFIX);
  if (!isRole && !interaction.customId.startsWith(CARAVAN_PREFIX)) return;

  const prefix = isRole ? ROLE_PREFIX : CARAVAN_PREFIX;
  const [ownerId, action, ...rest] = interaction.customId.slice(prefix.length).split("_");
  // ownerId 0 是公開訊息上的按鈕，誰都能按
  if (ownerId !== "0" && interaction.user.id !== ownerId) {
    return interaction.reply(v2Ephemeral(errorContainer("這不是你的面板", "只有開這個面板的人能按。", "打 /鎮 開自己的。")));
  }
  if (!canUseTown(interaction.user.id)) return interaction.reply(v2Ephemeral(notOpenContainer()));
  const rl = consume(interaction.user.id, "btn:caravan", { windowMs: 1000, max: 1 });
  if (!rl.allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }

  const actor: caravan.CaravanActor = {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    member: interaction.member,
    username: interaction.user.username,
  };
  const list = async (notice?: string) => {
    const job = await jobService.getState(client, actor.userId, actor.guildId);
    const docs = await caravan.listOpen(client, actor.guildId);
    return { ...v2(buildList(actor.userId, docs, notice, caravan.maxCargoOf(job))), allowedMentions: NO_PING };
  };

  try {
    if (ownerId === "0") {
      // 加入商隊的結果只給本人看，劫匪身分不能曝光
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const side = action === "raid" ? "raid" : "escort";
      const result = await caravan.join(client, actor, rest[0], side);
      if (!result.ok) {
        return await interaction.editReply(v2(errorContainer(result.problem.title, result.problem.detail, result.problem.hint)));
      }
      await interaction.editReply(await list(side === "raid" ? "🥷 你埋伏好了，結算時見。" : "🛡️ 你加入護衛了。"));
      // 公告上的護衛人數是公開資訊，跟著更新
      if (side === "escort" && !interaction.message.flags.has(MessageFlags.Ephemeral)) {
        await interaction.message.edit({ ...v2(buildAnnouncement(result.doc)), allowedMentions: NO_PING }).catch(() => {});
      }
      return;
    }

    if (!(await deferUpdateSafe(interaction))) return;

    if (isRole) {
      let notice: string | undefined;
      if (action in roles.ROLES && !(await unlocks(client, actor.userId, actor.guildId)).role) {
        notice = `❌ 加入第 ${town.unlock.roleDay} 天起才能選身分。`;
      } else if (action in roles.ROLES) {
        const chosen = await roles.chooseRole(client, actor.userId, actor.guildId, action as TownRole);
        notice = chosen ? "✅ 選好了。" : "❌ 這週已經選過了。";
      }
      const current = await roles.getRole(client, actor.userId, actor.guildId);
      return await interaction.editReply(v2(buildRoleView(actor.userId, current, notice)));
    }

    if (action === "list") return await interaction.editReply(await list());

    if (action === "new" && interaction.isStringSelectMenu()) {
      const [cargo, recruit] = interaction.values[0].split(":").map(Number);
      const job = await jobService.getState(client, actor.userId, actor.guildId);
      return await interaction.editReply(
        v2(
          buildCreateConfirm(actor.userId, cargo, recruit === 1, feeOf(cargo), job.job === "merchant", caravan.earnCapOf(job)),
        ),
      );
    }

    if (action === "create") {
      const result = await caravan.create(client, actor, {
        cargo: Number(rest[0]),
        recruit: rest[1] === "1",
        channelId: interaction.channelId,
      });
      if (!result.ok) return await interaction.followUp(problemView(result.problem));
      await interaction.editReply(await list("✅ 商隊公告貼出去了。"));
      await interaction.followUp({ ...v2(buildAnnouncement(result.doc)), allowedMentions: NO_PING });
    }
  } catch (error) {
    logger.error(`handleCaravan ${action}:\n${error}\n${errStack(error)}`);
    const view = v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "打 /鎮 看目前狀態。"));
    await (interaction.deferred || interaction.replied ? interaction.followUp(view) : interaction.reply(view)).catch(
      () => {},
    );
  }
}

handleCaravan.customIdPrefixes = [CARAVAN_PREFIX, ROLE_PREFIX];

export = handleCaravan;
