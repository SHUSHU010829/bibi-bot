import { InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { DateTime } from "luxon";
import type { ChatInputCommandInteraction, Client } from "discord.js";
import { festival } from "../../config";
import * as clock from "../../features/festival/clock";
import * as lanternRunner from "../../features/festival/lanternRunner";
import * as lanternService from "../../features/festival/lanternService";
import * as nianRules from "../../features/festival/nianRules";
import { setClock } from "../../features/festival/tick";
import type { BibiCommand } from "../../types/command";
import { errMessage, errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const FORMAT = "yyyy-MM-dd HH:mm";
const zone = { zone: festival.timezone };
const formatNow = () => DateTime.fromMillis(clock.now(), zone).toFormat(FORMAT);

function statusText(): string {
  const night = nianRules.nightAt(clock.now());
  return [
    `活動時鐘：**${formatNow()}**${clock.isSimulated() ? "（🧪 試玩模式，不發獎勵）" : "（真實時間）"}`,
    night ? `年獸圍鎮：第 ${night.night} 晚` : "年獸圍鎮：不在檔期內",
  ].join("\n");
}

async function clearTestData(client: Client, guildId: string): Promise<number> {
  const seasons = [festival.nian.season, festival.lantern.season].map((s) => `${s}_test`);
  const byGuild = { guildId, season: { $in: seasons } };
  const removed = await Promise.all([
    client.nianNightsCollection.deleteMany(byGuild),
    client.nianActionsCollection.deleteMany(byGuild),
    client.lanternRiddlesCollection.deleteMany(byGuild),
    client.eventAnnouncementsCollection.deleteMany({ eventId: { $in: seasons } }),
  ]);
  return removed.reduce((s, r) => s + r.deletedCount, 0);
}

async function runClock(client: Client, interaction: ChatInputCommandInteraction, guildId: string): Promise<string> {
  const input = interaction.options.getString("時間")?.trim();
  if (!input) {
    await setClock(client, guildId, null);
    return `已回到真實時間。\n${statusText()}`;
  }
  if (!festival.enabled) return "❌ 節日活動目前關閉，不能試玩。";
  if (clock.isLivePeriod()) return "❌ 活動正在進行或剛結束，不能撥時鐘。";
  const target = DateTime.fromFormat(input, FORMAT, zone);
  if (!target.isValid) return `❌ 看不懂「${input}」。格式要像 \`2027-02-05 20:00\`。`;
  await setClock(client, guildId, target.toMillis());
  return `時鐘撥好了，該結算和公告的都跑過一次。\n${statusText()}`;
}

async function runLantern(client: Client, interaction: ChatInputCommandInteraction, guildId: string): Promise<string> {
  const no = interaction.options.getInteger("編號", true);
  const lantern = await lanternService.getLantern(client, guildId, no);
  if (!lantern) return `❌ 沒有第 ${no} 盞燈謎。`;
  if (interaction.options.getSubcommand() === "remove-lantern") {
    const removed = await lanternService.remove(client, lantern);
    if (!removed) return `❌ 第 ${no} 盞已經下架了。`;
    await lanternRunner.refreshMessage(client, removed);
    return `已下架第 ${no} 盞燈謎，這盞不計分。`;
  }
  const restored = await lanternService.restore(client, lantern);
  if (!restored) return `❌ 第 ${no} 盞沒有被下架。`;
  await lanternRunner.refreshMessage(client, restored);
  return `已恢復第 ${no} 盞燈謎，之後不會再因為檢舉自動下架。`;
}

const command: BibiCommand = {
  subcommandOnly: true,
  data: new SlashCommandBuilder()
    .setName("festival-admin")
    .setDescription("[ADMIN] 春節檔管理：試玩時鐘、下架燈謎")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName("status").setDescription("看活動時鐘與目前進度"))
    .addSubcommand((sub) =>
      sub
        .setName("clock")
        .setDescription("試玩用：把活動時間撥到指定時刻，不填就回到真實時間")
        .addStringOption((o) => o.setName("時間").setDescription("例如 2027-02-05 20:00（台灣時間）")),
    )
    .addSubcommand((sub) => sub.setName("clear-test").setDescription("清掉試玩資料（不會動到正式紀錄）"))
    .addSubcommand((sub) =>
      sub
        .setName("remove-lantern")
        .setDescription("下架一盞燈謎")
        .addIntegerOption((o) => o.setName("編號").setDescription("燈謎編號").setRequired(true).setMinValue(1)),
    )
    .addSubcommand((sub) =>
      sub
        .setName("restore-lantern")
        .setDescription("恢復被下架的燈謎")
        .addIntegerOption((o) => o.setName("編號").setDescription("燈謎編號").setRequired(true).setMinValue(1)),
    ),
  ephemeral: true,

  run: async (client, interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guildId = interaction.guildId as string;
    try {
      const sub = interaction.options.getSubcommand();
      let reply = statusText();
      if (sub === "clock") reply = await runClock(client, interaction, guildId);
      else if (sub === "clear-test") reply = `清掉 ${await clearTestData(client, guildId)} 筆試玩資料。`;
      else if (sub.endsWith("-lantern")) reply = await runLantern(client, interaction, guildId);
      await interaction.editReply(reply);
    } catch (e) {
      logger.error(`/伺服器管理 春節檔：\n${errStack(e) || e}`);
      await interaction.editReply(`❌ 執行失敗：${errMessage(e)}`).catch(() => {});
    }
  },
};

export = command;
