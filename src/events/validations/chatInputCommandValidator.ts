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
import { commandModule } from "../../features/guildSettings/catalog";
import { buildModuleDisabledContainer, buildNotServedContainer } from "../../features/guildSettings/view";
import { guildCommandChannels, hiddenSubcommands, isModuleEnabled, isServedGuild } from "../../features/guildSettings/service";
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

// 「信箱 待收」這種完整名稱；沒有子指令就只有指令名
function fullCommandName(interaction: ChatInputCommandInteraction) {
  try {
    return [
      interaction.commandName,
      interaction.options.getSubcommandGroup(false),
      interaction.options.getSubcommand(false),
    ].filter(Boolean).join(" ");
  } catch {
    return interaction.commandName;
  }
}

async function chatInputCommandValidator(client: Client, interaction: ChatInputCommandInteraction) {
  if (!interaction.isChatInputCommand()) return;
  const localCommands = getLocalCommands();
  // 母指令執行時會改寫子指令名稱，先記下玩家實際輸入的
  const fullName = fullCommandName(interaction);

  try {
    const commandObject = localCommands.find(
      (cmd) => !cmd.subcommandOnly && cmd.data.name === interaction.commandName
    );
    if (!commandObject) return;
    const target = commandObject.route?.(interaction) ?? commandObject;

    if (interaction.guildId && !isServedGuild(interaction.guildId)) {
      await safeReply(interaction, { components: [buildNotServedContainer()] });
      return;
    }
    // 關掉的功能不會註冊指令，但使用者端的指令選單可能還沒更新
    const commandMod = commandModule(interaction.commandName);
    if (commandMod && !isModuleEnabled(interaction.guildId, commandMod.key)) {
      await safeReply(interaction, { components: [buildModuleDisabledContainer(commandMod)] });
      return;
    }
    const topOption = fullName.split(" ")[1];
    if (topOption && hiddenSubcommands(interaction.guildId, interaction.commandName).includes(topOption)) {
      await safeReply(interaction, {
        components: [errorContainer(`### 🔒 只有主伺服器能使用 \`/${fullName}\`\n-# 這份內容是所有伺服器共用的。`)],
      });
      return;
    }

    // 遊戲房討論串：所有遊戲指令豁免頻道分流，但管理 / 開發者指令一律擋下。
    const inGameRoom = isGameRoom(interaction.channelId);
    if (inGameRoom && (commandObject.devOnly || isAdminCommand(commandObject))) {
      await safeReply(interaction, {
        components: [errorContainer(gameRoom.adminBlockedNotice)],
      });
      return;
    }

    // 頻道分流：各伺服器自己設定，沒設定就不限制。私人(ephemeral)與管理員/開發者指令豁免。
    // 用錯頻道就回覆一則 ephemeral 提醒，引導到對應頻道。
    // 測試機器人的伺服器沒有設定檔裡那些頻道，分流會把指令全部擋掉
    if (interaction.guildId && !inGameRoom && process.env.TEST_BOT !== "true") {
      const exempt =
        target.adminAnyChannel &&
        interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
      const allowed = exempt ? null : allowedChannelsFor(target, guildCommandChannels(interaction.guildId));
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
          content: `🚫 \`/${commandObject.route ? fullName : interaction.commandName}\` 不能在這裡使用喔！請到 ${mentions} 使用這個指令。`,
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

    if (target.testMode) {
      if (interaction.guildId !== serverId) {
        await safeReply(interaction, {
          components: [errorContainer(`${mConfig.commandTestMode}`)],
        });
        return;
      }
    }

    // 母指令與實際子指令的權限都要過，子指令沒宣告時仍受母指令限制
    const userPermissions = new Set([
      ...(commandObject.userPermissions ?? []),
      ...(target.userPermissions ?? []),
    ]);
    if (userPermissions.size) {
      for (const permission of userPermissions) {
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

    if (target.botPermissions?.length) {
      for (const permission of target.botPermissions) {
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

    recordUsage(commandObject.route ? fullName : interaction.commandName);
    await commandObject.run(client, interaction);
  } catch (err) {
    const cmdLabel = `/${fullName}`;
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
