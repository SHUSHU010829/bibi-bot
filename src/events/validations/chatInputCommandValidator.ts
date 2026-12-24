import { buildRedirect, isReplacedCommand } from "../../features/town/cutover";
import {
ContainerBuilder,
  TextDisplayBuilder,
  PermissionFlagsBits,
  MessageFlags
} from "discord.js";

function parseColor(value: unknown) {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return 0xed4245;
  const trimmed = value.replace(/^#/, "");
  const n = Number.parseInt(trimmed, 16);
  return Number.isFinite(n) ? n : 0xed4245;
}

function errorContainer(text: string) {
  return new ContainerBuilder()
    .setAccentColor(parseColor(mConfig.embedColorError))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
}
import {
developersId,
  serverId,
  commandChannels,
  commandChannelsHidden,
  gameRoom
} from "../../config";
import mConfig = require("../../messageConfig.json");
import getLocalCommands = require("../../utils/getLocalCommands");
import { consume } from "../../utils/rateLimiter";
import {
allowedChannelsFor,
  isAdminCommand
} from "../../utils/commandChannelGuard";
import { isGameRoom } from "../../features/gameRoom/service";
import { recordUsage } from "../../utils/commandUsageTracker";
import { errCode, errStack } from "../../utils/errorInfo";
import type { ChatInputCommandInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

// 賭場類指令冷卻較短，避免打斷遊戲節奏
const CASINO_COMMANDS = new Set(["賭場"]);

// Discord 互動 token 只有 3 秒效期；超過就會回 10062 Unknown interaction。
// 這個錯誤已經無法挽救，記下警告就好，不要再嘗試回覆。
const UNKNOWN_INTERACTION = 10062;

async function safeReply(
  interaction: ChatInputCommandInteraction,
  payload: { content?: string; components?: ContainerBuilder[] },
) {
  try {
    const flags = payload?.components
      ? MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
      : MessageFlags.Ephemeral;
    const finalPayload = { ...payload, flags };
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(finalPayload);
    } else {
      await interaction.reply(finalPayload);
    }
  } catch (replyErr) {
    if (errCode(replyErr) !== UNKNOWN_INTERACTION) {
      logger.error(`回覆驗證訊息失敗：${replyErr}`);
    }
  }
}

async function chatInputCommandValidator(client: Client, interaction: ChatInputCommandInteraction) {
  if (!interaction.isChatInputCommand()) return;
  const localCommands = getLocalCommands();

  try {
    const commandObject = localCommands.find(
      (cmd) => cmd.data.name === interaction.commandName
    );
    if (!commandObject) return;

    // 遊戲房討論串：所有遊戲指令豁免頻道分流，但管理 / 開發者指令一律擋下。
    const inGameRoom = isGameRoom(interaction.channelId);
    if (inGameRoom && (commandObject.devOnly || isAdminCommand(commandObject))) {
      await safeReply(interaction, {
        components: [errorContainer(gameRoom.adminBlockedNotice)],
      });
      return;
    }

    // 頻道分流：只在主伺服器生效。私人(ephemeral)與管理員/開發者指令豁免。
    // 用錯頻道就回覆一則 ephemeral 提醒，引導到對應頻道。
    // 測試機器人的伺服器沒有設定檔裡那些頻道，分流會把指令全部擋掉
    if (interaction.guildId === serverId && !inGameRoom && process.env.TEST_BOT !== "true") {
      const allowed = allowedChannelsFor(commandObject, commandChannels);
      // 討論串繼承母頻道的指令權限：母頻道在白名單，串內就放行（例：公會大廳聊天串）。
      const parentId = interaction.channel?.isThread?.()
        ? interaction.channel.parentId
        : null;
      const channelOk =
        allowed &&
        (allowed.includes(interaction.channelId) ||
          (parentId && allowed.includes(parentId)));
      if (allowed && !channelOk) {
        const hidden = new Set(commandChannelsHidden || []);
        const visible = allowed.filter((id) => !hidden.has(id));
        const mentions = (visible.length ? visible : allowed)
          .map((id) => `<#${id}>`)
          .join("、");
        await safeReply(interaction, {
          content: `🚫 \`/${commandObject.data.name}\` 不能在這裡使用喔！請到 ${mentions} 使用這個指令。`,
        });
        return;
      }
    }

    // 速率限制：開發者與管理員豁免
    // 成員快取沒命中時 interaction.member 是 APIInteractionGuildMember（沒有頂層 id），
    // 開發者判定改讀 interaction.user
    const isDev = developersId.includes(interaction.user.id);
    const isAdmin = interaction.memberPermissions?.has(
      PermissionFlagsBits.Administrator
    );
    if (!isDev && !isAdmin) {
      const cmdName = interaction.commandName;
      const windowMs = CASINO_COMMANDS.has(cmdName) ? 1500 : 3000;
      const r = consume(interaction.user.id, `cmd:${cmdName}`, {
        windowMs,
        max: 1,
      });
      if (!r.allowed) {
        const sec = Math.ceil(r.retryAfterMs / 1000);
        await safeReply(interaction, {
          content: `⏳ 操作太頻繁，請 ${sec} 秒後再試。`,
        });
        return;
      }
    }

    if (commandObject.devOnly) {
      if (!developersId.includes(interaction.user.id)) {
        await safeReply(interaction, {
          components: [errorContainer(`${mConfig.commandDevOnly}`)],
        });
        return;
      }
    }

    if (commandObject.testMode) {
      if (interaction.guildId !== serverId) {
        await safeReply(interaction, {
          components: [errorContainer(`${mConfig.commandTestMode}`)],
        });
        return;
      }
    }

    if (commandObject.userPermissions?.length) {
      for (const permission of commandObject.userPermissions) {
        // APIInteractionGuildMember 的 permissions 是字串，沒有 has()；
        // memberPermissions 兩種形狀都拿得到
        if (interaction.memberPermissions?.has(permission)) {
          continue;
        }
        await safeReply(interaction, {
          components: [errorContainer(`${mConfig.userNoPermissions}`)],
        });
        return;
      }
    }

    if (commandObject.botPermissions?.length) {
      for (const permission of commandObject.botPermissions) {
        const bot = interaction.guild?.members.me;
        if (bot?.permissions.has(permission)) {
          continue;
        }
        await safeReply(interaction, {
          components: [errorContainer(`${mConfig.botNoPermissions}`)],
        });
        return;
      }
    }

    if (isReplacedCommand(interaction.commandName)) {
      await safeReply(interaction, { components: [buildRedirect(interaction.user.id)] });
      return;
    }

    recordUsage(interaction.commandName);
    await commandObject.run(client, interaction);
  } catch (err) {
    const sub = (() => {
      try {
        const group = interaction.options.getSubcommandGroup(false);
        const name = interaction.options.getSubcommand(false);
        return [group, name].filter(Boolean).join(" ");
      } catch (_) {
        return "";
      }
    })();
    const cmdLabel = sub
      ? `/${interaction.commandName} ${sub}`
      : `/${interaction.commandName}`;
    const userLabel = `${interaction.user?.tag ?? "?"}(${interaction.user?.id ?? "?"})`;

    if (errCode(err) === UNKNOWN_INTERACTION) {
      // 互動已逾期，通常是指令在 3 秒內沒有 defer/reply。
      // 不要再嘗試回覆，避免再次拋出 10062 連鎖。
      logger.warn(
        `${cmdLabel} 互動已逾期（10062）— 指令在 3 秒內未呼叫 deferReply/reply。user=${userLabel}`
          );
      return;
    }

    logger.error(
      `${cmdLabel} 執行失敗 user=${userLabel}\n${errStack(err) || err}`
        );
    await safeReply(interaction, {
      content: "🔧 指令執行時發生錯誤，請稍後再試或呼叫舒舒！",
    });
  }
}

export = chatInputCommandValidator;
