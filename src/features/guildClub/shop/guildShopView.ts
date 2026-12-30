import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder } from "discord.js";
import { guildShop } from "../../../config";
import { COIN_EMOJI } from "../../../constants/coin";
import { OK_COLOR, divider, relTime, text } from "../../town/uiCommon";
import type { BuyResult, ShopState } from "./guildShopService";
import { nextRotation } from "./shelf";

export const GUILD_SHOP_PREFIX = "gshop_";
const SHOP_COLOR = 0xd4a24c;
const n = (v: number) => v.toLocaleString();

const button = (userId: string, action: string, label: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(`${GUILD_SHOP_PREFIX}${userId}_${action}`).setLabel(label).setStyle(style);
const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);

export function buildShop(userId: string, state: ShopState): ContainerBuilder {
  const treasury = state.club.treasury_current || 0;
  const container = new ContainerBuilder()
    .setAccentColor(SHOP_COLOR)
    .addTextDisplayComponents(
      text(
        `# 🛒 ${state.club.name}的商店\n` +
          `金庫可分配 **${n(treasury)}** ${COIN_EMOJI}　換貨 ${relTime(nextRotation())}\n` +
          `-# 你付折扣價，差額由金庫出。每樣商品本週第一次賣出時，金庫另付 ${n(guildShop.restockFee)} 進貨費。` +
          (state.eligibleAt ? `\n⏳ 入會滿 ${guildShop.tenureHours} 小時才能買，${relTime(state.eligibleAt)} 開放給你。` : ""),
      ),
    );
  for (const { offer, bought, stocked, treasuryCost } of state.rows) {
    const soldOut = bought >= offer.weeklyLimit;
    const poor = treasury < treasuryCost;
    const label = soldOut ? "這週買完了" : poor ? "金庫不足" : `買 1 份（${n(offer.price)}）`;
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(
        text(
          `**${offer.item.name}**${offer.exclusive ? "　`公會限定`" : ""}\n` +
            `~~${n(offer.listPrice)}~~ **${n(offer.price)}** ${COIN_EMOJI}　本週 ${bought}/${offer.weeklyLimit}\n` +
            `-# ${offer.item.description}\n` +
            `-# 金庫這次出 ${n(treasuryCost)}${stocked ? "" : "（含進貨費）"}` +
            (poor && !soldOut ? `，還差 ${n(treasuryCost - treasury)}，用 /公會 捐款 補` : ""),
        ),
      )
      .addActionRowComponents(
        row(
          button(userId, `buy_${offer.id}`, label, ButtonStyle.Success).setDisabled(soldOut || poor || !!state.eligibleAt),
        ),
      );
  }
  return container;
}

export function buildBought(userId: string, result: BuyResult): ContainerBuilder {
  const { offer } = result;
  const use =
    offer.item.type === "role_color"
      ? "到 /背包 裝備後名字才會變色。"
      : offer.item.type === "fishing_rare_bait"
        ? "到 /背包 打開自動吃餌，釣魚時才會用掉。"
      : result.expiresAt
        ? `生效到 <t:${Math.floor(result.expiresAt.getTime() / 1000)}:f>。`
        : "";
  return new ContainerBuilder()
    .setAccentColor(OK_COLOR)
    .addTextDisplayComponents(
      text(
        `### ✅ 買到 ${offer.item.name}\n` +
          `你付 ${n(offer.price)}，金庫出 ${n(result.treasuryCost)}${result.restocked ? "（含進貨費，這週其他人買就不用再付）" : ""}。\n` +
          `餘額 ${n(result.balanceAfter)} ${COIN_EMOJI}` +
          (use ? `\n-# ${use}` : ""),
      ),
    )
    .addActionRowComponents(row(button(userId, "open", "繼續逛公會商店")));
}

export const shopEntryButton = (userId: string) => button(userId, "open", "公會商店").setEmoji("🛒");
