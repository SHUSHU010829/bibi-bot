import "colors";
import { primeCache } from "../../features/gameRoom/service";

async function primeGameRoomCache(client) {
  await primeCache(client).catch((e) =>
    console.log(`[GAMEROOM] primeCache failed: ${e.message}`.red)
  );
}

export = primeGameRoomCache;
