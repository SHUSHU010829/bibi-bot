// 委託版的按鈕、選單與酬金表單。customId = commission_<ownerId>_<action>[_參數]
import {
  ActionRowBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  ContainerBuilder,
} from "discord.js";
import type { Client, Interaction, MessageComponentInteraction, ModalSubmitInteraction } from "discord.js";

import { canUseTown } from "../../features/town/access";
import * as commission from "../../features/town/commission/commissionService";
import {
  COMMISSION_PREFIX,
  buildAnnouncement,
  buildBoard,
  buildConfirmView,
  commissionId,
  rewardHint,
  wantSummary,
  type BoardTab,
} from "../../features/town/commission/commissionView";
import { errorContainer, notOpenContainer, text, v2, v2Ephemeral, TOWN_COLOR } from "../../features/town/uiCommon";
import { materialLabel } from "../../features/mining/craftMaterials";
import * as marketplaceService from "../../features/marketplace/marketplaceService";
import * as itemAccess from "../../features/marketplace/itemAccess";
import * as jobService from "../../features/town/jobs/jobService";
import { GEAR, gearLabel } from "../../features/town/jobs/gearLabels";
import type { CommissionKind, GearKey, MarketListing } from "../../types/db";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const problemView = (p: commission.Problem) => v2Ephemeral(errorContainer(p.title, p.detail, p.hint));
const NO_PING = { parse: [] as never[] };

async function boardView(
  client: Client,
  actor: commission.CommissionActor,
  tab: BoardTab = "svc",
  page = 0,
  notice?: string,
) {
  const size = commission.cfg().pageSize;
  const filter = {
    guild_id: actor.guildId,
    listing_type: "want" as const,
    status: "active" as const,
    pay_kind: "coin" as const,
  };
  let pages: number;
  let services: Awaited<ReturnType<typeof commission.listOpen>>["docs"] = [];
  let wants: MarketListing[] = [];
  if (tab === "svc") {
    const open = await commission.listOpen(client, actor.guildId, page);
    services = open.docs;
    pages = open.pages;
  } else {
    pages = Math.max(1, Math.ceil((await client.marketListingsCollection.countDocuments(filter)) / size));
    wants = await client.marketListingsCollection.find(filter).sort({ created_at: -1 }).skip(page * size).limit(size).toArray();
  }
  return v2(buildBoard(actor.userId, { tab, page, pages, services, wants, notice }));
}

async function rewardModal(client: Client, actor: commission.CommissionActor, kind: CommissionKind, target: string) {
  const job = await jobService.getState(client, actor.userId, actor.guildId);
  const fee = job.job === "merchant" ? "免手續費" : "另收手續費";
  const ownerId = actor.userId;
  return new ModalBuilder()
    .setCustomId(commissionId(ownerId, "reward", kind, target))
    .setTitle(kind === "repair" ? "代修委託" : kind === "meal" ? "訂便當" : "訂遠征道具")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("reward")
          .setLabel(`酬金（${rewardHint()}，${fee}）`)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(9),
      ),
    );
}

function selectPanel(body: string, customId: string, options: { value: string; label: string; description?: string }[]) {
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(body))
    .addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(customId).setPlaceholder("選一個").addOptions(options.slice(0, 25)),
      ),
    );
}

async function submitReward(
  client: Client,
  interaction: ModalSubmitInteraction,
  actor: commission.CommissionActor,
  kind: CommissionKind,
  target: string,
) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const raw = interaction.fields.getTextInputValue("reward").replace(/[,，\s]/g, "");
  const result = await commission.post(client, actor, { kind, target, reward: Number(raw) });
  if (!result.ok) {
    return interaction.editReply(v2(errorContainer(result.problem.title, result.problem.detail, result.problem.hint)));
  }
  await interaction.editReply(await boardView(client, actor, "svc", 0, "✅ 委託貼上去了。"));
  await interaction.followUp({ ...v2(buildAnnouncement(result.doc)), allowedMentions: NO_PING });
}

async function handleComponent(
  client: Client,
  interaction: MessageComponentInteraction,
  actor: commission.CommissionActor,
  action: string,
  rest: string[],
) {
  const ownerId = actor.userId;
  if (action === "open") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    return interaction.editReply(await boardView(client, actor));
  }

  // 酬金表單必須是第一個回應，不能先 defer
  if (action === "repairslot" && interaction.isStringSelectMenu()) {
    return interaction.showModal(await rewardModal(client, actor, "repair", interaction.values[0]));
  }
  if (action === "recipe" && interaction.isStringSelectMenu()) {
    return interaction.showModal(await rewardModal(client, actor, "meal", interaction.values[0]));
  }
  if (action === "gearitem" && interaction.isStringSelectMenu()) {
    const item = interaction.values[0];
    return interaction.showModal(await rewardModal(client, actor, item === "kit" ? "kit" : "bento", item));
  }

  // 面板上的按鈕是自己看得到的版面；從公開面板進來要另開一則
  if (!interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  } else if (!(await deferUpdateSafe(interaction))) {
    return;
  }

  if (action === "board") {
    return interaction.editReply(await boardView(client, actor, rest[0] as BoardTab, Math.max(0, Number(rest[1]) || 0)));
  }

  if (action === "newrepair") {
    const slots = await commission.repairableSlots(client, actor);
    if (!slots.length) {
      return interaction.followUp(
        problemView({ title: "沒有要修的裝備", detail: "身上的裝備耐久都是滿的。", hint: "用壞了再來發委託。" }),
      );
    }
    return interaction.editReply(
      v2(
        selectPanel(
          "### 🔧 哪一件要請人修？\n修理材料由接單人出，你付酬金。",
          commissionId(ownerId, "repairslot"),
          slots.map((s) => ({ value: s.slot, label: s.label.replace(/<a?:\w+:\d+>\s*/g, ""), description: `耐久 ${s.current}/${s.max}` })),
        ),
      ),
    );
  }

  if (action === "newmeal") {
    return interaction.editReply(
      v2(
        selectPanel(
          "### 🍱 想訂哪一道？\n接單人從自己的食物倉庫交貨。",
          commissionId(ownerId, "recipe"),
          commission.recipeChoices().map((c) => ({ value: c.value, label: c.label.replace(/<a?:\w+:\d+>\s*/g, "") })),
        ),
      ),
    );
  }

  if (action === "newgear") {
    return interaction.editReply(
      v2(
        selectPanel(
          "### 🧰 想訂哪種遠征道具？\n便當要廚師做，工具要工匠做。",
          commissionId(ownerId, "gearitem"),
          commission.GEAR_ORDERS.map((key) => ({ value: key, label: GEAR[key].name, description: GEAR[key].effect })),
        ),
      ),
    );
  }

  const id = rest.join("_");
  if (action === "cancel") {
    const result = await commission.cancel(client, actor, id);
    if (!result.ok) return interaction.followUp(problemView(result.problem));
    return interaction.editReply(await boardView(client, actor, "svc", 0, "✅ 已取消，酬金和手續費退回給你。"));
  }

  if (action === "accept") {
    const doc = await commission.getCommission(client, actor.guildId, id);
    if (!doc || doc.status !== "open") {
      return interaction.followUp(
        problemView({ title: "接不到了", detail: "這張委託已經結束。", hint: "重新整理委託版看看。" }),
      );
    }
    let body = `### ${commission.commissionTitle(doc)}\n<@${doc.requesterId}>　酬金 **${doc.reward.toLocaleString()}**`;
    let blocked = false;
    if (doc.kind === "repair") {
      const quote = await commission.repairQuote(client, actor, doc);
      if (!quote) {
        body += "\n\n對方的裝備已經換掉或修好了。按確定會把這張單作廢退款。";
      } else {
        blocked = quote.materials.some((m) => m.have < m.need);
        body += `\n耐久 ${quote.current} → ${quote.after}（上限 ${quote.max}）\n\n**你要付出的材料**\n${quote.materials
          .map((m) => `${m.have >= m.need ? "✅" : "❌"} ${materialLabel(m.mat, m.need)}（你有 ${m.have}）`)
          .join("\n")}`;
      }
    } else if (doc.kind === "bento" || doc.kind === "kit") {
      const have = (await jobService.gearOf(client, actor.userId, actor.guildId))[doc.target as GearKey] || 0;
      blocked = have < 1;
      body += `\n\n**你要交出**\n${blocked ? "❌" : "✅"} ${gearLabel(doc.target as GearKey)} ×1（你有 ${have}）`;
    } else {
      const food = await commission.mealFor(client, actor, doc.target);
      blocked = !food;
      body += food
        ? `\n\n會交出你倉庫裡一份新鮮度 ${Math.round(food.freshness * 100)}% 的${commission.mealLabel(doc.target)}。`
        : `\n\n❌ 你手上沒有新鮮度 ${Math.round(commission.cfg().minMealFreshness * 100)}% 以上的${commission.mealLabel(doc.target)}。\n-# 先用 /料理 做一份。`;
    }
    return interaction.editReply({
      ...v2(buildConfirmView(body, commissionId(ownerId, "confirm", id), commissionId(ownerId, "board", "svc", 0), blocked)),
      allowedMentions: NO_PING,
    });
  }

  if (action === "confirm") {
    const result = await commission.accept(client, actor, id);
    if (!result.ok) return interaction.followUp(problemView(result.problem));
    await interaction.editReply(
      await boardView(client, actor, "svc", 0, `✅ 完成委託，收到 **${result.doc.reward.toLocaleString()}** 逼幣。`),
    );
    return interaction.followUp({
      content: `🤝 <@${result.doc.requesterId}> 你的委託「${commission.commissionTitle(result.doc)}」由 <@${ownerId}> 完成了。`,
      allowedMentions: { users: [result.doc.requesterId] },
    });
  }

  if (action === "deliver") {
    const listing = await client.marketListingsCollection.findOne({ guild_id: actor.guildId, listing_id: id });
    if (!listing || listing.status !== "active") {
      return interaction.followUp(
        problemView({ title: "交不了了", detail: "這張收購單已經結束。", hint: "重新整理委託版看看。" }),
      );
    }
    return interaction.editReply({
      ...v2(
        buildConfirmView(
          `### ${wantSummary(listing)}\n<@${listing.seller_id}>\n\n確定後會從你的背包扣掉物品並收款。`,
          commissionId(ownerId, "wantok", id),
          commissionId(ownerId, "board", "wants", 0),
        ),
      ),
      allowedMentions: NO_PING,
    });
  }

  if (action === "wantok") {
    const result = await marketplaceService.fulfillWant(client, {
      listingId: id,
      sellerId: ownerId,
      guildId: actor.guildId,
      sellerName: actor.username,
      member: actor.member,
    });
    if (!result.ok) {
      const detail =
        result.reason === "insufficient"
          ? `你只有 ${result.have} 個。`
          : result.reason === "buyer_full"
            ? "對方的背包放不下。"
            : result.reason === "own_listing"
              ? "這是你自己的收購單。"
              : "這張收購單已經結束。";
      return interaction.followUp(problemView({ title: "交貨失敗", detail, hint: "重新整理委託版看看。" }));
    }
    const item = marketplaceService.resolveListingItem(result.listing);
    const label = itemAccess.itemLabel(item.item_type, item.item_key, result.listing.qty);
    marketplaceService.dmUser(
      client,
      result.listing.seller_id,
      `📋 你的收購單 **#${result.listing.listing_id}** 有人交貨了，你收到 ${label}。`,
    );
    return interaction.editReply(await boardView(client, actor, "wants", 0, `✅ 交出 ${label}，收到 **${result.proceeds.toLocaleString()}** 逼幣。`));
  }
}

async function handleCommission(client: Client, interaction: Interaction) {
  if (!interaction.isMessageComponent() && !interaction.isModalSubmit()) return;
  if (!interaction.customId.startsWith(COMMISSION_PREFIX)) return;

  const [ownerId, action, ...rest] = interaction.customId.slice(COMMISSION_PREFIX.length).split("_");
  if (action !== "open" && interaction.user.id !== ownerId) {
    return interaction.reply(
      v2Ephemeral(errorContainer("這不是你的委託版", "只有開這個版面的人能按。", "打 /鎮 開自己的。")),
    );
  }
  if (!canUseTown(interaction.user.id)) return interaction.reply(v2Ephemeral(notOpenContainer()));
  const rl = consume(interaction.user.id, "btn:commission", { windowMs: 700, max: 1 });
  if (!rl.allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }

  const actor: commission.CommissionActor = {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    member: interaction.member,
    username: interaction.user.username,
  };

  try {
    if (interaction.isModalSubmit()) {
      if (action !== "reward") return;
      return await submitReward(client, interaction, actor, rest[0] as CommissionKind, rest.slice(1).join("_"));
    }
    return await handleComponent(client, interaction, actor, action, rest);
  } catch (error) {
    logger.error(`handleCommission ${action}:\n${error}\n${errStack(error)}`);
    const view = v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "打 /鎮 重開委託版看看。"));
    await (interaction.deferred || interaction.replied ? interaction.followUp(view) : interaction.reply(view)).catch(
      () => {},
    );
  }
}

handleCommission.customIdPrefixes = [COMMISSION_PREFIX];

export = handleCommission;
