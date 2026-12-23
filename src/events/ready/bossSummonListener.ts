// 討伐能量：訂閱地下城事件，累積召喚能量 + 發放個人額外攻擊次數。
// 以 eventBus 訂閱方式接事件，不在 dungeonService 內互相寫死 hook。
import { boss } from "../../config";
import * as bus from "../../features/eventBus";
import * as bossSummon from "../../features/boss/bossSummon";
import type { Client } from "discord.js";

function bossSummonListener(client: Client) {
  if (!boss?.enabled || !boss?.summon?.enabled) return;

  bus.on("dungeon.cleared", (p) =>
    bossSummon.onDungeonCleared(client, p),
  );
  bus.on("dungeon.mini_boss_defeated", (p) =>
    bossSummon.onMiniBossDefeated(client, p),
  );
}

export = bossSummonListener;
