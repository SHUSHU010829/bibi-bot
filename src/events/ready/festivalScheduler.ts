import type { Client } from "discord.js";
import { festival, serverId } from "../../config";
import { tickAll } from "../../features/festival/tick";
import { registerCron } from "../../utils/cronRegistry";

async function festivalScheduler(client: Client) {
  if (!festival.enabled) return;
  registerCron(client, {
    name: "festival.tick",
    label: "春節檔：年獸結算與燈謎公布",
    schedule: "* * * * *",
    timezone: festival.timezone,
    runner: () => tickAll(client, serverId),
  });
}

export = festivalScheduler;
