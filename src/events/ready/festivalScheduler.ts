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
    // 每分鐘跑一次；資料庫短暫斷線不能讓整個檔期停掉
    maxConsecutiveErrors: Infinity,
    runner: () => tickAll(client, serverId),
  });
}

export = festivalScheduler;
