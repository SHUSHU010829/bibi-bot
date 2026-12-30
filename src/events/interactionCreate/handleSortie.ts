// 出勤的按鈕與選單。customId = sortie_<ownerId>_<action>[_參數]
import { MessageFlags } from "discord.js";
import type { ButtonInteraction, Client, StringSelectMenuInteraction } from "discord.js";

import { fishing } from "../../config";
import { canUseTown } from "../../features/town/access";
import * as sortie from "../../features/town/sortie/sortieService";
import * as dungeonRun from "../../features/town/sortie/dungeonRun";
import { cfg, segmentBoost } from "../../features/town/sortie/rules";
import {
  SORTIE_PREFIX,
  buildConfirm,
  lowOddsWarning,
  buildPicker,
  buildSpots,
  buildTripCard,
  spotName,
  type SpotOption,
} from "../../features/town/sortie/sortieView";
import { errorContainer, notOpenContainer, v2, v2Ephemeral } from "../../features/town/uiCommon";
import * as dungeonService from "../../features/mining/dungeonService";
import * as floorService from "../../features/dungeon/floorService";
import { getOrCreate } from "../../features/mining/miningProfile";
import { locationUnlockDesc } from "../../features/fishing/fishService";
import applyQuestHooks = require("../../features/quests/applyQuestHooks");
import type { SortieLocation, SortieTripDoc } from "../../types/db";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

type Interaction = ButtonInteraction | StringSelectMenuInteraction;

const problemView = (p: sortie.Problem) => v2Ephemeral(errorContainer(p.title, p.detail, p.hint));
const percent = (n: number) => `${Math.round(n * 100)}%`;

async function spotOptions(client: Client, actor: sortie.SortieActor, location: SortieLocation): Promise<SpotOption[]> {
  if (location === "water") {
    const locations = fishing.locations as Record<string, { name: string; emoji?: string }>;
    return Object.entries(locations).map(([key, loc]) => ({
      value: key,
      label: loc.name,
      emoji: loc.emoji,
      description: `解鎖條件：${locationUnlockDesc(key)}`,
    }));
  }
  if (location === "work") {
    return sortie.workTypes().map((t) => ({
      value: t.key,
      label: t.name || "打工",
      emoji: t.emoji,
      description: (t as { desc?: string }).desc?.slice(0, 100),
    }));
  }
  const profile = await getOrCreate(client, actor.userId, actor.guildId);
  const level = await dungeonService.getPlayerLevel(client, actor.userId, actor.guildId);
  return floorService.listThemes(profile, level).flatMap((themeState) => {
    if (!themeState.unlocked) return [];
    const themeId = themeState.theme.id;
    return floorService.listFloors(profile, level, themeId).flatMap((state, index) => {
      if (!state.unlocked) return [];
      const option = `${themeId}:${state.floor.floor}`;
      return [{ value: option, label: spotName("dungeon", option), description: `${state.floor.name || `第 ${index + 1} 層`}・${dungeonRun.themeHint(themeId)}` }];
    });
  });
}

async function confirmLines(
  client: Client,
  actor: sortie.SortieActor,
  location: SortieLocation,
  option: string,
): Promise<string[]> {
  const zones = sortie.currentZones(actor.guildId);
  const lines = [`**${spotName(location, option)}**`];
  if (location === "dungeon") {
    const spot = dungeonRun.parseFloor(option);
    const odds = await dungeonRun.winOdds(client, actor, spot, segmentBoost(spot.floor, 1));
    lines.push(`每段 ${cfg().dungeon.battlesPerSegment} 場連戰，血量帶到下一場。第一段三連勝機率 **${percent(odds)}**。`);
    lines.push(`🎁 ${dungeonRun.themeName(spot.theme)}的掉落：${dungeonRun.themeHint(spot.theme)}`);
    const warning = lowOddsWarning(odds);
    if (warning) lines.push(warning);
    lines.push(`-# 第二、三段怪物會變強。打輸只帶回 ${percent(cfg().failKeepPct)}。`);
  } else if (location === "work") {
    lines.push(`上 ${cfg().work.shiftsPerTrip} 個班，做完直接領錢。`);
  } else {
    lines.push("第一段沒有風險。之後每段會先告訴你風險和份量。");
  }
  if (zones.hot === location) lines.push("🔥 本週熱區：第三段稀有素材加倍");
  if (zones.danger === location) lines.push("⚠️ 本週危險區：風險升一級");
  return lines;
}

async function showTrip(client: Client, actor: sortie.SortieActor, trip: SortieTripDoc) {
  const canReroll = await sortie.canReroll(client, actor, trip);
  return v2(buildTripCard(actor.userId, trip, { canReroll }));
}

/** 出勤走到終點就結算；回傳要顯示的卡片 */
async function finish(client: Client, interaction: Interaction, actor: sortie.SortieActor, settlement: sortie.Settlement) {
  await applyQuestHooks(
    client,
    {
      interaction,
      user: interaction.user,
      userId: actor.userId,
      guildId: actor.guildId,
      member: interaction.member,
      username: actor.username,
    },
    settlement.hooks,
  );
  return v2(buildTripCard(actor.userId, settlement.trip, { settlement }));
}

async function advance(client: Client, interaction: Interaction, actor: sortie.SortieActor, trip: SortieTripDoc) {
  if (!trip.outcome) return showTrip(client, actor, trip);
  const settlement = await sortie.settle(client, actor, trip, trip.outcome);
  return settlement ? finish(client, interaction, actor, settlement) : showTrip(client, actor, trip);
}

async function handleSortie(client: Client, interaction: Interaction) {
  if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;
  if (!interaction.customId.startsWith(SORTIE_PREFIX)) return;

  const [ownerId, action, ...rest] = interaction.customId.slice(SORTIE_PREFIX.length).split("_");
  if (interaction.user.id !== ownerId) {
    return interaction.reply(
      v2Ephemeral(errorContainer("這不是你的出勤", "只有出勤的本人能按。", "打 /鎮 開自己的。")),
    );
  }
  if (!canUseTown(interaction.user.id)) return interaction.reply(v2Ephemeral(notOpenContainer()));
  const rl = consume(interaction.user.id, "btn:sortie", { windowMs: 700, max: 1 });
  if (!rl.allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }

  const actor: sortie.SortieActor = {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    member: interaction.member,
    username: interaction.user.username,
  };
  // 公開卡片上的「再出勤」要另開自己看得到的面板，不能把卡片蓋掉
  const onPanel = interaction.message.flags.has(MessageFlags.Ephemeral);

  try {
    if (action === "go" && !onPanel) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      return await interaction.editReply(v2(buildPicker(ownerId, sortie.currentZones(actor.guildId))));
    }
    if (!(await deferUpdateSafe(interaction))) return;

    if (action === "go") {
      return await interaction.editReply(v2(buildPicker(ownerId, sortie.currentZones(actor.guildId))));
    }

    if (action === "loc" && interaction.isStringSelectMenu()) {
      const location = interaction.values[0] as SortieLocation;
      if (location === "mine") {
        return await interaction.editReply(
          v2(buildConfirm(ownerId, location, "", await confirmLines(client, actor, location, ""))),
        );
      }
      const options = await spotOptions(client, actor, location);
      if (!options.length) {
        return await interaction.followUp(
          problemView({ title: "還沒有能去的地方", detail: `${sortie.LOCATIONS[location].name}目前沒有解鎖任何選項。`, hint: "升級後再回來看看。" }),
        );
      }
      return await interaction.editReply(
        v2(buildSpots(ownerId, location, options, location === "dungeon" ? "只列出已解鎖的樓層。" : "")),
      );
    }

    if (action === "spot" && interaction.isStringSelectMenu()) {
      const location = rest[0] as SortieLocation;
      const option = interaction.values[0];
      const problem = await sortie.checkStart(client, actor, location, option);
      if (problem) return await interaction.followUp(problemView(problem));
      return await interaction.editReply(
        v2(buildConfirm(ownerId, location, option, await confirmLines(client, actor, location, option))),
      );
    }

    if (action === "start") {
      const location = rest[0] as SortieLocation;
      // 釣點名稱本身含底線（lava_lake）
      const option = rest.slice(1).join("_");
      const result = await sortie.start(client, actor, location, option);
      if (!result.ok) return await interaction.followUp(problemView(result.problem));
      await interaction.followUp({
        ...(await advance(client, interaction, actor, result.trip)),
        allowedMentions: { parse: [] },
      });
      return await interaction.editReply(
        v2(buildConfirm(ownerId, location, option, ["出發了，出勤卡片在下面 ⬇️", "要再跑一趟可以直接按出發。"])),
      );
    }

    if (action === "resume") {
      const trip = await sortie.openTrip(client, actor);
      if (!trip) {
        return await interaction.editReply(v2(buildPicker(ownerId, sortie.currentZones(actor.guildId))));
      }
      return await interaction.followUp({
        ...(await advance(client, interaction, actor, trip)),
        allowedMentions: { parse: [] },
      });
    }

    const tripId = rest[0];
    if (action === "stop") {
      const settlement = await sortie.stop(client, actor, tripId);
      if (!settlement) {
        return await interaction.followUp(
          v2Ephemeral(errorContainer("現在不能收工", "這趟已經結束，或上一步還在處理。", "等幾秒，或打 /鎮 看狀態。")),
        );
      }
      return await interaction.editReply({
        ...(await finish(client, interaction, actor, settlement)),
        allowedMentions: { parse: [] },
      });
    }

    if (action === "reroll") {
      const result = await sortie.reroll(client, actor, tripId);
      if (!result.ok) return await interaction.followUp(problemView(result.problem));
      return await interaction.editReply({ ...(await showTrip(client, actor, result.trip)), allowedMentions: { parse: [] } });
    }

    if (action === "deeper" || action === "boss") {
      const result = await sortie.deeper(client, actor, tripId, { boss: action === "boss" });
      if (!result.ok) return await interaction.followUp(problemView(result.problem));
      const view = await advance(client, interaction, actor, result.trip);
      await interaction.editReply({ ...view, allowedMentions: { parse: [] } });
      // 第三段的勝負另外發一行公開短訊，改訊息不會通知到頻道
      if (result.trip.segment === 3) {
        const won = result.trip.outcome !== "fail";
        await interaction.followUp({
          content: won
            ? `🎉 <@${ownerId}> 在 ${spotName(result.trip.location, result.trip.option)} 走完第三段，滿載而歸！`
            : `💥 <@${ownerId}> 在 ${spotName(result.trip.location, result.trip.option)} 的第三段翻車了。`,
          allowedMentions: { parse: [] },
        });
      }
    }
  } catch (error) {
    logger.error(`handleSortie ${action}:\n${error}\n${errStack(error)}`);
    const view = v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "打 /鎮 看目前狀態。"));
    await (interaction.deferred || interaction.replied ? interaction.followUp(view) : interaction.reply(view)).catch(
      () => {},
    );
  }
}

handleSortie.customIdPrefixes = [SORTIE_PREFIX];

export = handleSortie;
