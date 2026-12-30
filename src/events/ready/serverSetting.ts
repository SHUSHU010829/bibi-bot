import type { Client, ClientUser } from "discord.js";
import { DateTime } from "luxon";
import { presence } from "../../config";
import { pickPresence } from "../../features/presence/pickPresence";
import { registerCron } from "../../utils/cronRegistry";
import logger = require("../../utils/logger");

let current: string | null = null;

function rotatePresence(client: Client) {
  // ready 之後 client.user 必定存在
  const self = client.user as ClientUser;
  const next = pickPresence(DateTime.now().setZone(presence.timezone).hour, current);
  self.setActivity(next);
  current = next.name;
  return { name: next.name };
}

function serverSetting(client: Client) {
  rotatePresence(client);
  registerCron(client, {
    name: "presence.rotate",
    label: "機器人狀態輪替",
    schedule: presence.schedule,
    timezone: presence.timezone,
    runner: () => rotatePresence(client),
  });

  logger.info(`${client.user?.username} is online!`);
}

export = serverSetting;
