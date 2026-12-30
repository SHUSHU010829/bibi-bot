import { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder } from "discord.js";
import type { Client, User } from "discord.js";

import duelService = require("./duelService");
import { COIN_EMOJI } from "../../constants/coin";

export async function buildDuelHistory(client: Client, guildId: string, target: User) {
  const { recent, wins, losses, total } = await duelService.getHistory(client, {
    guildId,
    userId: target.id,
    limit: 10,
  });

  const winRate = total > 0 ? Math.round((wins / total) * 100) : 0;

  const container = new ContainerBuilder()
    .setAccentColor(0xe67e22)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ⚔️ 決鬥戰績 ・ ${target}\n` +
          `**${wins}** 勝 **${losses}** 負（共 ${total} 場，勝率 **${winRate}%**）`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder());

  if (recent.length === 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "📊 還沒有完成過任何決鬥，快用 `/決鬥` 開戰！"
      )
    );
  } else {
    const lines = recent.map((d) => {
      const isWin = d.winner_id === target.id;
      const isChallenger = d.challenger_id === target.id;
      const oppId = isChallenger ? d.opponent_id : d.challenger_id;
      const epoch = Math.floor(
        new Date(d.completed_at || d.updated_at || Date.now()).getTime() / 1000
      );
      const tag = isWin ? "🏆 勝" : "💀 負";
      const bet = d.bet || 0;
      const pot = d.pot ?? bet * 2; // 舊紀錄未存 pot，回退為全額彩池
      const amount = isWin
        ? `+${(pot - bet).toLocaleString()}`
        : `-${bet.toLocaleString()}`;
      return `${tag} vs <@${oppId}> ・ 賭注 ${(d.bet || 0).toLocaleString()} ・ ${amount} ${COIN_EMOJI} ・ <t:${epoch}:R>`;
    });
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**最近 ${recent.length} 場**\n${lines.join("\n")}`)
    );
  }

  return container;
}
