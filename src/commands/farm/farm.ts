import {
  MessageFlags,
  InteractionContextType,
  ApplicationCommandOptionType,
} from "discord.js";

import { farming } from "../../config";
import { getOrCreate } from "../../features/mining/miningProfile";
import farmService = require("../../features/farm/farmService");
import { buildFarmContainer } from "../../features/farm/farmView";
import { resolveStamina, staminaMax, getMemberClub } from "../../features/mining/dungeonService";
import worldEventBuffs = require("../../features/worldEvent/worldEventBuffs");
import { getFoodFarmYieldBonus } from "../../features/fishing/cookService";

import toCommandJSON = require("../../utils/commandData");
import harvestCmd = require("./harvest");
import fertilizeCmd = require("./fertilize");
import type { APIApplicationCommandSubcommandOption } from "discord.js";
import type { BibiCommand } from "../../types/command";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

// 把獨立指令模組的 builder 轉成 /農場 底下的 subcommand
function toSubcommand(mod: BibiCommand): APIApplicationCommandSubcommandOption {
  const json = toCommandJSON(mod.data);
  return {
    type: ApplicationCommandOptionType.Subcommand,
    name: json.name,
    description: json.description,
    options: (json.options || []) as APIApplicationCommandSubcommandOption["options"],
  };
}

const command: BibiCommand = {
  data: {
    name: "農場",
    description: "農場：查看狀態、收成、施肥 🌾",
    contexts: [InteractionContextType.Guild],
    options: [
      {
        type: ApplicationCommandOptionType.Subcommand,
        name: "查看",
        description: "查看你的農場狀態 🌾",
        options: [],
      },
      toSubcommand(harvestCmd),
      toSubcommand(fertilizeCmd),
    ],
  },

  run: async (client, interaction) => {
    const sub = interaction.options.getSubcommand();
    if (sub === "收成") return harvestCmd.run(client, interaction);
    if (sub === "施肥") return fertilizeCmd.run(client, interaction);

    await interaction.deferReply();
    try {
      if (!farming?.enabled) return interaction.editReply("🔧 農場系統尚未啟動！");

      const userId = interaction.user.id;
      const guildId = interaction.guildId as string;

      const profile = await getOrCreate(client, userId, guildId);
      const plotCount = farmService.getPlotCount(profile);
      const plots = await farmService.getPlots(client, userId, guildId, plotCount);

      // 兌現已排定且到時間的入侵（陷阱優先抵擋）；觸發與 /收成 走同一支共用邏輯。
      const { trapBlocksRemaining, trapBlocksUsedThisOpen, trapBlocksBlocked, trapFailures, trapHoldings } =
        await farmService.applyPendingRaids(client, { userId, guildId, plots, profile });

      const club = await getMemberClub(client, userId, guildId);
      const sMax = staminaMax(guildId, interaction.member, club);
      const stamina = resolveStamina(profile, sMax).stamina;

      const worldYieldPct = (worldEventBuffs.getCachedBuffs(guildId).farm_yield_pct || 0) / 100;
      const foodYieldPct = getFoodFarmYieldBonus(profile);

      const container = buildFarmContainer({
        plots,
        userId,
        plotCount,
        maxPlots: farming.maxPlots || 8,
        stamina,
        trapBlocksRemaining,
        trapBlocksUsedThisOpen,
        trapBlocksBlocked,
        trapFailures,
        trapHoldings,
        foodYieldPct,
        worldYieldPct,
      });

      await interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
      });
    } catch (error) {
      logger.error(`/農場:\n${error}\n${errStack(error)}`);
      await interaction.editReply("🔧 農場讀取失敗，請呼叫舒舒！").catch(() => {});
    }
  },
};

export = command;
