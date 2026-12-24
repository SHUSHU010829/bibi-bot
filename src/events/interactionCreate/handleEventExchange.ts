import {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags
} from "discord.js";
import * as eventExchangeService from "../../features/event/eventExchangeService";
import {
  buildExchangeView,
  buildQtyModal,
  parseExchangeId,
  EXCHANGE_BTN_PREFIX,
  EXCHANGE_ALL_BTN_PREFIX,
  EXCHANGE_QTY_BTN_PREFIX,
  EXCHANGE_QTY_MODAL_PREFIX
} from "../../features/event/eventExchangeView";
import { consume } from "../../utils/rateLimiter";
import { errStack } from "../../utils/errorInfo";
import type {
  ButtonInteraction,
  Client,
  ModalSubmitInteraction,
  SendableChannels
} from "discord.js";
import logger = require("../../utils/logger");

function errorContainer(title: string, detail?: string | null, hint?: string | null) {
  const c = new ContainerBuilder()
    .setAccentColor(0xe74c3c)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`));
  if (detail) {
    c.addSeparatorComponents(new SeparatorBuilder()).addTextDisplayComponents(
      new TextDisplayBuilder().setContent(detail),
    );
  }
  if (hint) {
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${hint}`));
  }
  return c;
}

function costLabel(cost: { emoji: string; name: string }) {
  return `${cost.emoji} ${cost.name}`;
}

// 兌換到限定稱號時，在頻道發個公開小通知（換完不補、值得炫耀一下）。
function limitedTitleNotice(userId: string, eventName: string, titleId: string) {
  return new ContainerBuilder()
    .setAccentColor(0xf1c40f)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🎉 限定稱號到手！\n<@${userId}> 在 **${eventName}** 兌換到限定稱號 **${eventExchangeService.titleName(titleId)}**！`,
      ),
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "-# 活動限定・換完不補，用 `/稱號 設定` 掛上錢包卡炫耀一下 🏅",
      ),
    );
}

type RedeemFailure = Extract<Awaited<ReturnType<typeof eventExchangeService.redeem>>, { ok: false }>;

function failureContainer(result: RedeemFailure) {
  switch (result.reason) {
    case "not_found":
      return errorContainer(
        "⌛ 兌換活動已結束",
        "這個兌換項目所屬的活動已經結束了。",
        "重新開 `/兌換所` 看看目前有什麼",
      );
    case "limit":
      return errorContainer(
        "🚫 已達兌換上限",
        `**${result.exchange.name}** 每人上限 ${result.limit} 次，你已換滿。`,
        "把剩下的留著換別的獎勵吧",
      );
    case "insufficient":
      return errorContainer(
        `❌ ${result.cost.name}不足`,
        `**${result.exchange.name}**\n需要：${costLabel(result.cost)} ×${result.need}\n持有：**${result.have}**（還差 ${result.need - result.have}）`,
        `活動期間多用 \`${result.cost.source}\` 收集，湊齊再回來`,
      );
    case "too_many":
      return errorContainer(
        "❌ 換不了這麼多份",
        `**${result.exchange.name}**\n想換：**${result.count}** 份（需要 ${costLabel(result.cost)} ×${result.count * result.cost.qty}）\n持有：**${result.have}**` +
          (result.remaining === null ? "" : `\n剩餘兌換次數：**${result.remaining}**`),
        `目前最多可以換 ${result.max} 份`,
      );
    default:
      return errorContainer(
        "🔁 兌換未完成",
        "剛剛兌換沒成功（可能同時操作），請再試一次。",
        "重開 `/兌換所` 查看最新狀態",
      );
  }
}

function replyError(
  interaction: ButtonInteraction | ModalSubmitInteraction,
  container: ContainerBuilder,
) {
  return interaction.reply({
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  });
}

async function openQtyModal(client: Client, interaction: ButtonInteraction, exchangeId: string) {
  const { items } = await eventExchangeService.listExchanges(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
  const item = items.find((x) => x.id === exchangeId);
  if (!item) return replyError(interaction, failureContainer({ ok: false, reason: "not_found" }));
  return interaction.showModal(buildQtyModal(interaction.user.id, item));
}

async function handleEventExchange(
  client: Client,
  interaction: ButtonInteraction | ModalSubmitInteraction,
) {
  if (!interaction.isButton() && !interaction.isModalSubmit()) return;
  const parsed = parseExchangeId(interaction.customId || "");
  if (!parsed) return;

  const { ownerId, exchangeId, action } = parsed;

  if (interaction.user.id !== ownerId) {
    return interaction.reply({
      content: "❌ 這不是你的兌換所面板！請自己用 `/兌換所` 開啟。",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (action === "openQty" && interaction.isButton()) {
    try {
      return await openQtyModal(client, interaction, exchangeId);
    } catch (error) {
      logger.error(`兌換所自訂數量:\n${error}\n${errStack(error)}`);
      return interaction
        .reply({ content: "🔧 開啟失敗，請呼叫舒舒！", flags: MessageFlags.Ephemeral })
        .catch(() => {});
    }
  }

  let count = 1;
  if (interaction.isModalSubmit()) {
    const raw = interaction.fields.getTextInputValue("qty").normalize("NFKC").trim();
    count = Number(raw);
    if (!Number.isInteger(count) || count <= 0) {
      return replyError(
        interaction,
        errorContainer("❌ 數量無效", `你輸入了「${raw}」`, "請輸入正整數，例如 5"),
      );
    }
  }

  const rl = consume(interaction.user.id, "event:exchange", { windowMs: 2500, max: 1 });
  if (!rl.allowed) {
    return interaction.reply({
      content: "⏳ 手速太快了，稍等一下再兌換。",
      flags: MessageFlags.Ephemeral,
    });
  }

  try {
    const result = await eventExchangeService.redeem(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
      username: interaction.user.username,
      member: interaction.member,
      exchangeId,
      all: action === "all",
      count,
    });

    if (!result.ok) {
      return replyError(interaction, failureContainer(result));
    }

    // 成功：刷新面板並置頂成功橫幅
    const banner =
      `✅ **兌換成功${result.times > 1 ? `（一鍵換 ${result.times} 份）` : ""}！** ` +
      `花費 ${costLabel(result.cost)} ×${result.costQty}` +
      `，獲得 ${result.rewardText}。`;
    const { active, items } = await eventExchangeService.listExchanges(client, {
      userId: interaction.user.id,
      guildId: interaction.guildId as string,
    });
    const view = buildExchangeView({
      ownerId: interaction.user.id,
      active,
      items,
      banner,
      selectedFish: result.cost.key,
    });
    // 彈窗一定是從面板按鈕開的，所以 modal 也能直接更新原面板
    if (interaction.isButton() || interaction.isFromMessage()) await interaction.update(view);

    // 限定稱號初次到手 → 頻道公開小通知（兌換面板本身是 ephemeral，其他人看不到）
    // 不能用 followUp：它會掛成「回覆」那個 ephemeral 面板，其他人只看到「無法載入訊息」。
    if (result.titleAward?.newlyAdded) {
      const publicTarget = interaction.channel as SendableChannels | null;
      await publicTarget
        ?.send({
          components: [
            limitedTitleNotice(
              interaction.user.id,
              result.exchange.eventName,
              result.titleAward.titleId,
            ),
          ],
          flags: MessageFlags.IsComponentsV2,
        })
        .catch((error: unknown) => logger.warn(`兌換所稱號公告發送失敗:\n${error}`));
    }
    return;
  } catch (error) {
    logger.error(`兌換所按鈕:\n${error}\n${errStack(error)}`);
    return interaction
      .reply({ content: "🔧 兌換失敗，請呼叫舒舒！", flags: MessageFlags.Ephemeral })
      .catch(() => {});
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = [
  EXCHANGE_BTN_PREFIX,
  EXCHANGE_ALL_BTN_PREFIX,
  EXCHANGE_QTY_BTN_PREFIX,
  EXCHANGE_QTY_MODAL_PREFIX,
] as const;

export = Object.assign(handleEventExchange, { customIdPrefixes });
