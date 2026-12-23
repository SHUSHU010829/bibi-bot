import { primeCache } from "../../features/gameRoom/service";
import type { Client } from "discord.js";
import logger = require("../../utils/logger");

async function primeGameRoomCache(client: Client) {
  await primeCache(client).catch((e) =>
    logger.error(`[GAMEROOM] primeCache failed: ${e.message}`)
  );
}

export = primeGameRoomCache;
