import "colors";
import { primeCache } from "../../features/gameRoom/service";
import type { Client } from "discord.js";

async function primeGameRoomCache(client: Client) {
  await primeCache(client).catch((e) =>
    console.log(`[GAMEROOM] primeCache failed: ${e.message}`.red)
  );
}

export = primeGameRoomCache;
