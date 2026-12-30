// 遠征的按鈕與選單。customId = expedition_<ownerId|0>_<action>[_遠征id_戰術_便當_工具]
import { MessageFlags } from "discord.js";
import type { ButtonInteraction, Client, StringSelectMenuInteraction } from "discord.js";

import { canUseTown } from "../../features/town/access";
import * as expedition from "../../features/town/expedition/expeditionService";
import { tacticsFor } from "../../features/town/expedition/expeditionRules";
import {
  EXPEDITION_PREFIX,
  buildLegReport,
  buildList,
  buildPrep,
  buildRecruit,
  buildResult,
} from "../../features/town/expedition/expeditionView";
import { getOrCreate } from "../../features/mining/miningProfile";
import * as jobService from "../../features/town/jobs/jobService";
import { FOOD_KEYS, KIT_KEYS, gearLabel } from "../../features/town/jobs/gearLabels";
import { errorContainer, notOpenContainer, v2, v2Ephemeral } from "../../features/town/uiCommon";
import type { ExpeditionDoc, ExpeditionTactic, GearKey } from "../../types/db";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const NO_PING = { parse: [] as never[] };
const problemView = (p: expedition.Problem) => v2Ephemeral(errorContainer(p.title, p.detail, p.hint));

/** 按一下換下一個手上有的道具，最後回到不帶 */
function cycle(current: GearKey | null, keys: GearKey[], gear: Partial<Record<GearKey, number>>): GearKey | null {
  const owned = keys.filter((k) => (gear[k] || 0) > 0);
  const next = current ? owned.indexOf(current) + 1 : 0;
  return owned[next] ?? null;
}

async function prepView(
  client: Client,
  actor: expedition.ExpeditionActor,
  doc: ExpeditionDoc,
  choice: expedition.Choice,
  notice?: string,
) {
  const info = await expedition.preview(client, actor, doc, choice);
  return v2(
    buildPrep(actor.userId, doc, info.choice, {
      floor: info.floor,
      reach: info.reach,
      winRate: info.winRate,
      boost: info.mods.boost,
      countered: info.mods.countered,
      tactics: info.tactics,
      gear: info.gear,
      notice,
    }),
  );
}

const defaultChoice = (doc: ExpeditionDoc): expedition.Choice => ({
  tactic: tacticsFor(doc.legs.length)[0],
  food: null,
  kit: null,
  floor: null,
  leg: doc.legs.length,
});

async function handleExpedition(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;
  if (!interaction.customId.startsWith(EXPEDITION_PREFIX)) return;

  const [ownerId, action, ...rest] = interaction.customId.slice(EXPEDITION_PREFIX.length).split("_");
  if (ownerId !== "0" && interaction.user.id !== ownerId) {
    return interaction.reply(v2Ephemeral(errorContainer("這不是你的面板", "只有開這個面板的人能按。", "打 /鎮 開自己的。")));
  }
  if (!canUseTown(interaction.user.id)) return interaction.reply(v2Ephemeral(notOpenContainer()));
  const rl = consume(interaction.user.id, "btn:expedition", { windowMs: 700, max: 1 });
  if (!rl.allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }

  const actor: expedition.ExpeditionActor = {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    member: interaction.member,
    username: interaction.user.username,
  };
  const list = async (notice?: string) => {
    const [docs, gear, profile] = await Promise.all([
      expedition.listOpen(client, actor.guildId),
      jobService.gearOf(client, actor.userId, actor.guildId),
      getOrCreate(client, actor.userId, actor.guildId),
    ]);
    return { ...v2(buildList(actor.userId, docs, gear, profile.treasure_maps || 0, notice)), allowedMentions: NO_PING };
  };

  try {
    // 公開訊息上的入口，誰按都開自己的出發畫面
    if (ownerId === "0") {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const doc = await expedition.get(client, actor.guildId, rest[0]);
      const problem = doc ? await expedition.canRun(client, actor, doc) : null;
      if (!doc || problem) {
        const p = problem ?? { title: "找不到這趟遠征", detail: "可能已經結束很久了。", hint: "打 /鎮 看現有的團。" };
        return await interaction.editReply(v2(errorContainer(p.title, p.detail, p.hint)));
      }
      return await interaction.editReply(await prepView(client, actor, doc, defaultChoice(doc)));
    }

    if (!(await deferUpdateSafe(interaction))) return;

    if (action === "list") return await interaction.editReply(await list());

    if (action === "buy") {
      const key = rest[0] === "toolbox" ? "toolbox" : "ration";
      const result = await jobService.buyGear(client, actor, key);
      if (!result.ok) return await interaction.followUp(problemView(result.problem));
      return await interaction.editReply(await list(`✅ 買了 ${gearLabel(key)}，花 ${result.price.toLocaleString()}。`));
    }

    if (action === "open" && interaction.isStringSelectMenu()) {
      const result = await expedition.open(client, actor, {
        depth: Number(interaction.values[0]),
        channelId: interaction.channelId,
      });
      if (!result.ok) return await interaction.followUp(problemView(result.problem));
      await interaction.editReply(await list("✅ 開團了，徵棒公告貼在下面。"));
      return await interaction.followUp({ ...v2(buildRecruit(result.doc)), allowedMentions: NO_PING });
    }

    if (action === "map") {
      const result = await expedition.attachMap(client, actor, rest[0]);
      if (!result.ok) return await interaction.followUp(problemView(result.problem));
      await interaction.editReply(await list("✅ 附上藏寶圖，第 2 棒變成寶藏室了。沒打到第 2 棒會還你。"));
      return await interaction.followUp({ ...v2(buildRecruit(result.doc)), allowedMentions: NO_PING });
    }

    const [id, tactic, foodRaw, kitRaw, floorRaw, legRaw] = rest;
    const doc = await expedition.get(client, actor.guildId, id);
    if (!doc || doc.status !== "open" || doc.legs.length >= doc.conditions.length) {
      return await interaction.editReply(await list("❌ 那一棒已經被接走，或遠征結束了。"));
    }

    if (action === "prep") {
      const problem = await expedition.canRun(client, actor, doc);
      if (problem) return await interaction.followUp(problemView(problem));
      return await interaction.editReply(await prepView(client, actor, doc, defaultChoice(doc)));
    }

    const choice: expedition.Choice = {
      tactic: tactic as ExpeditionTactic,
      food: FOOD_KEYS.includes(foodRaw as GearKey) ? (foodRaw as GearKey) : null,
      kit: KIT_KEYS.includes(kitRaw as GearKey) ? (kitRaw as GearKey) : null,
      floor: Number(floorRaw) || null,
      leg: Number(legRaw),
    };
    // 這張畫面停著的期間，棒次已經往後了：重畫，不扣任何東西
    if (choice.leg !== doc.legs.length) {
      const problem = await expedition.canRun(client, actor, doc);
      if (problem) return await interaction.followUp(problemView(problem));
      return await interaction.editReply(
        await prepView(client, actor, doc, defaultChoice(doc), "⚠️ 上一棒剛被接走，路況變了，請重新確認。"),
      );
    }

    if (action === "tactic" && interaction.isStringSelectMenu()) {
      choice.tactic = interaction.values[0] as ExpeditionTactic;
      return await interaction.editReply(await prepView(client, actor, doc, choice));
    }
    if (action === "floor" && interaction.isStringSelectMenu()) {
      choice.floor = Number(interaction.values[0]) || null;
      return await interaction.editReply(await prepView(client, actor, doc, choice));
    }
    if (action === "food" || action === "kit") {
      const gear = await jobService.gearOf(client, actor.userId, actor.guildId);
      if (action === "food") choice.food = cycle(choice.food, FOOD_KEYS, gear);
      else choice.kit = cycle(choice.kit, KIT_KEYS, gear);
      if (!choice.food && !choice.kit && !FOOD_KEYS.concat(KIT_KEYS).some((k) => (gear[k] || 0) > 0)) {
        return await interaction.followUp(
          problemView({ title: "沒有道具", detail: "你手上沒有便當或工具。", hint: "回遠征列表跟雜貨攤買，或在委託版向廚師、工匠訂。" }),
        );
      }
      return await interaction.editReply(await prepView(client, actor, doc, choice));
    }

    if (action === "go") {
      const result = await expedition.runLeg(client, actor, id, choice);
      if (!result.ok) return await interaction.followUp(problemView(result.problem));
      await interaction.editReply(await list(result.leg.won ? "✅ 這一棒打贏了。" : "💥 這一棒打輸了，隊伍繼續。"));
      await interaction.followUp({ ...v2(buildLegReport(result)), allowedMentions: NO_PING });
      if (result.settlement) {
        const users = result.settlement.payouts.map((p) => p.userId);
        await interaction.followUp({ ...v2(buildResult(result.settlement)), allowedMentions: { users } });
      }
    }
  } catch (error) {
    logger.error(`handleExpedition ${action}:\n${error}\n${errStack(error)}`);
    const view = v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "打 /鎮 看目前狀態。"));
    await (interaction.deferred || interaction.replied ? interaction.followUp(view) : interaction.reply(view)).catch(
      () => {},
    );
  }
}

handleExpedition.customIdPrefixes = [EXPEDITION_PREFIX];

export = handleExpedition;
