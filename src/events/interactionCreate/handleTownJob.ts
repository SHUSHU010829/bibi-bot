// 職業頁的按鈕與選單。customId = townjob_<ownerId>_<action>
import { MessageFlags } from "discord.js";
import type { ButtonInteraction, Client, StringSelectMenuInteraction } from "discord.js";

import { canUseTown } from "../../features/town/access";
import * as apService from "../../features/town/apService";
import * as jobService from "../../features/town/jobs/jobService";
import { cfg, talentById, JOBS } from "../../features/town/jobs/jobRules";
import { gearLabel } from "../../features/town/jobs/gearLabels";
import { buildJobView, JOB_PREFIX } from "../../features/town/jobs/jobView";
import { weekKey } from "../../features/town/roles";
import { weeklyZones } from "../../features/town/sortie/rules";
import { LOCATIONS } from "../../features/town/sortie/sortieService";
import { errorContainer, notOpenContainer, v2, v2Ephemeral } from "../../features/town/uiCommon";
import type { GearKey, JobKey } from "../../types/db";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

async function jobView(client: Client, userId: string, guildId: string, notice?: string) {
  const profile = await apService.getOrCreateTownProfile(client, userId, guildId);
  let nextZones: string | null = null;
  if (profile.job === "merchant") {
    const zones = weeklyZones(guildId, weekKey(Date.now() + 7 * 86400000));
    nextZones = `🔮 **下週行情**\n熱區：${LOCATIONS[zones.hot].name}　危險區：${LOCATIONS[zones.danger].name}`;
  }
  return v2(
    buildJobView(userId, profile, {
      plan: await jobService.craftPlan(client, userId, guildId),
      nextZones,
      switchFee: profile.job && !jobService.isMonday() ? cfg().switchFee : 0,
      notice,
    }),
  );
}

async function handleTownJob(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;
  if (!interaction.customId.startsWith(JOB_PREFIX)) return;

  const [ownerId, action, arg] = interaction.customId.slice(JOB_PREFIX.length).split("_");
  if (interaction.user.id !== ownerId) {
    return interaction.reply(v2Ephemeral(errorContainer("這不是你的面板", "只有開這個面板的人能按。", "打 /鎮 開自己的。")));
  }
  if (!canUseTown(interaction.user.id) || !cfg().enabled) return interaction.reply(v2Ephemeral(notOpenContainer()));
  const rl = consume(interaction.user.id, "btn:townjob", { windowMs: 1000, max: 1 });
  if (!rl.allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }
  if (!(await deferUpdateSafe(interaction))) return;

  const actor: jobService.JobActor = {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    member: interaction.member,
    username: interaction.user.username,
  };
  const show = async (notice?: string) =>
    interaction.editReply(await jobView(client, actor.userId, actor.guildId, notice));
  const problem = (p: jobService.Problem) => interaction.followUp(v2Ephemeral(errorContainer(p.title, p.detail, p.hint)));

  try {
    if (action === "pick" && interaction.isStringSelectMenu()) {
      const job = interaction.values[0] as JobKey;
      const result = await jobService.chooseJob(client, actor, job);
      if (!result.ok) return await problem(result.problem);
      const fee = result.fee ? `，花了 ${result.fee.toLocaleString()}` : "";
      return await show(`✅ 你現在是${JOBS[job].name}${fee}。`);
    }
    if (action === "talent" && interaction.isStringSelectMenu()) {
      const id = interaction.values[0];
      const chosen = await jobService.chooseTalent(client, actor.userId, actor.guildId, id);
      return await show(chosen ? `✅ 學會「${talentById(id)?.name}」。` : "❌ 這個天賦現在不能選。");
    }
    if (action === "craft") {
      const result = await jobService.craft(client, actor, arg as GearKey);
      if (!result.ok) return await problem(result.problem);
      return await show(`✅ 做好 ${gearLabel(result.output.gear)} ×${result.output.qty}，自己用或到委託版接單交給別人。`);
    }
    return await show();
  } catch (error) {
    logger.error(`handleTownJob ${action}:\n${error}\n${errStack(error)}`);
    await interaction
      .followUp(v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "打 /鎮 看目前狀態。")))
      .catch(() => {});
  }
}

handleTownJob.customIdPrefixes = [JOB_PREFIX];

export = handleTownJob;
