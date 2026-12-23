// 賭場「🔁 再來一局」按鈕統一處理器。
//
// 按鈕 customId = rb_<game>_<ownerId>（見 features/casino/replay.js）。
// 大多數遊戲：把上一注參數合成 interaction.options，直接交回原 slash 指令的 run() 重跑
// （run() 會自己 deferReply，產生一則全新的對局訊息）。
// 輪盤特例：bet 是用按鈕逐格累加的，重玩時直接重建一張「已預填同樣押注」的下注面板，
//          玩家只要再按一次「開轉」即可。

import { MessageFlags } from "discord.js";

import { consume } from "../../utils/rateLimiter";
import logger = require("../../utils/logger");
import { trackError, trackSuccess } from "../../utils/errorTracker";
import { parseReplayId, getLastBet, REPLAY_PREFIX } from "../../features/casino/replay";
import { isUnknownInteraction } from "../../utils/safeAck";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client } from "discord.js";

// game → 原 slash 指令模組路徑（懶載入，避免載入順序問題）
const GAME_COMMAND_PATHS = {
  slot: "../../commands/casino/slot",
  sicbo: "../../commands/casino/sicbo",
  blackjack: "../../commands/casino/blackjack",
  hilo: "../../commands/casino/hilo",
  crash: "../../commands/casino/crash",
  keno: "../../commands/casino/keno",
  dragonGate: "../../commands/casino/dragonGate",
  lottery: "../../commands/casino/lottery",
  tower: "../../commands/casino/tower",
  mines: "../../commands/casino/mines",
  plinko: "../../commands/casino/plinko",
  scratch: "../../commands/casino/scratch",
  baccarat: "../../commands/casino/baccarat",
  fishPrawnCrab: "../../commands/casino/fishPrawnCrab",
  luckyWheel: "../../commands/casino/luckyWheel",
  multiplierWheel: "../../commands/casino/multiplierWheel",
  casinoHoldem: "../../commands/casino/casinoHoldem",
  roulette: "../../commands/casino/roulette",
};

// 把存起來的選項 map 包成一個假的 interaction.options。
// 各指令都用對應型別的 getter 讀自己的選項，所以這裡不需區分型別，缺值一律回 null。
function makeOptions(
  map: Record<string, string | number | boolean | null | undefined> & { __subcommand?: string } = {},
) {
  const get = (name: string) => {
    const v = map[name];
    return v === undefined ? null : v;
  };
  return {
    getInteger: get,
    getString: get,
    getBoolean: get,
    getNumber: get,
    getUser: () => null,
    getMember: () => null,
    getChannel: () => null,
    getRole: () => null,
    getAttachment: () => null,
    getMentionable: () => null,
    getSubcommand: () => map.__subcommand ?? null,
    getSubcommandGroup: () => null,
  };
}

async function replyEphemeral(interaction: ButtonInteraction, content: string) {
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
    } else {
      await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    }
  } catch (_) {
    /* noop */
  }
}

async function handleCasinoReplayButton(client: Client, interaction: ButtonInteraction) {
  try {
    if (!interaction.isButton()) return;
    const parsed = parseReplayId(interaction.customId);
    if (!parsed) return;
    const { game, ownerId } = parsed;

    const rl = consume(interaction.user.id, "btn:casinoReplay", {
      windowMs: 2000,
      max: 1,
    });
    if (!rl.allowed) {
      await replyEphemeral(
        interaction,
        `⏳ 點太快了，等 ${Math.ceil(rl.retryAfterMs / 1000)} 秒。`
      );
      return;
    }

    // 只有本人能用自己的「再來一局」
    if (interaction.user.id !== ownerId) {
      await replyEphemeral(
        interaction,
        "🚫 這是別人的「再來一局」按鈕，請用指令自己開一局～"
      );
      return;
    }

    const lastBet = await getLastBet(client, {
      userId: ownerId,
      guildId: interaction.guildId as string,
      game,
    });
    if (!lastBet?.payload) {
      await replyEphemeral(
        interaction,
        "找不到可重玩的下注紀錄，先玩一局再用這顆按鈕吧！"
      );
      return;
    }

    const cmdPath = GAME_COMMAND_PATHS[game as keyof typeof GAME_COMMAND_PATHS];
    if (!cmdPath) {
      await replyEphemeral(interaction, "這個遊戲暫不支援再來一局。");
      return;
    }
    const cmd = require(cmdPath);
    if (typeof cmd?.run !== "function") return;

    // 合成 options 後交回原指令重跑（run() 會自己 deferReply 並產生新訊息）
    // 指令層只讀 options.getX()，這裡塞一份假的回去讓 run() 照原流程跑
    (interaction as unknown as { options: ReturnType<typeof makeOptions> }).options =
      makeOptions(lastBet.payload.options || {});
    await cmd.run(client, interaction);
    trackSuccess("casino-replay");
  } catch (err) {
    if (isUnknownInteraction(err)) return;
    logger.error(
      {
        source: "casino-replay",
        customId: interaction?.customId,
        err: errMessage(err),
        stack: errStack(err),
      },
      "賭場再來一局處理失敗"
    );
    trackError("casino-replay", err, { customId: interaction?.customId });
    await replyEphemeral(interaction, "🔧 再來一局失敗，請呼叫舒舒！");
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [REPLAY_PREFIX] as const;

export = Object.assign(handleCasinoReplayButton, { customIdPrefixes });
