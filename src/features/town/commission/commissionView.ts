// 委託版畫面。版面是開的人自己看得到；發單和完成另外發公開短訊。
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder } from "discord.js";
import { COIN_EMOJI } from "../../../constants/coin";
import type { CommissionDoc, MarketListing } from "../../../types/db";
import * as itemAccess from "../../marketplace/itemAccess";
import { TOWN_COLOR, text, divider, relTime } from "../uiCommon";
import { cfg, commissionTitle } from "./commissionService";

export const COMMISSION_PREFIX = "commission_";
export const commissionId = (ownerId: string, ...parts: (string | number)[]) =>
  `${COMMISSION_PREFIX}${ownerId}_${parts.join("_")}`;
/** 公開訊息上的入口，誰按都開自己的版面 */
export const OPEN_BOARD_ID = `${COMMISSION_PREFIX}0_open`;

export type BoardTab = "svc" | "wants";

const coins = (n: number) => `**${n.toLocaleString()}** ${COIN_EMOJI}`;
const button = (id: string, label: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);

export function wantSummary(listing: MarketListing): string {
  return `📦 收 **${itemAccess.itemLabel(listing.item_type ?? "ore", listing.item_key, listing.qty)}**　付 ${coins(listing.pay_coin || 0)}`;
}

export function buildBoard(
  ownerId: string,
  {
    tab,
    page,
    pages,
    services,
    wants,
    notice,
  }: {
    tab: BoardTab;
    page: number;
    pages: number;
    services: CommissionDoc[];
    wants: MarketListing[];
    notice?: string;
  },
): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(`## 📋 委託版${notice ? `\n${notice}` : ""}`))
    .addActionRowComponents(
      row(
        button(commissionId(ownerId, "board", "svc", 0), "代修・便當", tab === "svc" ? ButtonStyle.Primary : ButtonStyle.Secondary),
        button(commissionId(ownerId, "board", "wants", 0), "收購物品", tab === "wants" ? ButtonStyle.Primary : ButtonStyle.Secondary),
        // 鎮面板的 handler 看到不認得的動作就重畫首頁
        button(`town_${ownerId}_home`, "回鎮上"),
      ),
    );

  if (tab === "svc") {
    if (!services.length) container.addTextDisplayComponents(text("-# 目前沒有人發委託。"));
    for (const doc of services) {
      const own = doc.requesterId === ownerId;
      container
        .addSeparatorComponents(divider())
        .addTextDisplayComponents(
          text(
            `${commissionTitle(doc)}\n<@${doc.requesterId}>　酬金 ${coins(doc.reward)}　·　${relTime(doc.expires_at.getTime())} 到期`,
          ),
        )
        .addActionRowComponents(
          row(
            own
              ? button(commissionId(ownerId, "cancel", doc.commission_id), "取消並退款", ButtonStyle.Danger)
              : button(commissionId(ownerId, "accept", doc.commission_id), "接單", ButtonStyle.Success),
          ),
        );
    }
    container.addSeparatorComponents(divider()).addActionRowComponents(
      row(
        button(commissionId(ownerId, "newrepair"), "請人代修").setEmoji("🔧"),
        button(commissionId(ownerId, "newmeal"), "訂便當").setEmoji("🍱"),
        button(commissionId(ownerId, "newgear"), "訂遠征道具").setEmoji("🧰"),
      ),
    );
  } else {
    if (!wants.length) container.addTextDisplayComponents(text("-# 目前沒有收購單。"));
    for (const listing of wants) {
      const own = listing.seller_id === ownerId;
      container
        .addSeparatorComponents(divider())
        .addTextDisplayComponents(
          text(`${wantSummary(listing)}\n<@${listing.seller_id}>　·　${relTime(new Date(listing.expires_at as Date).getTime())} 到期`),
        )
        .addActionRowComponents(
          row(
            button(commissionId(ownerId, "deliver", listing.listing_id), own ? "這是你的收購單" : "交貨", ButtonStyle.Success).setDisabled(own),
          ),
        );
    }
    container.addSeparatorComponents(divider()).addTextDisplayComponents(text("-# 想收物品？用 `/市集 收購` 掛單，會出現在這裡。"));
  }

  if (pages > 1) {
    container.addActionRowComponents(
      row(
        // 尾碼只是讓 customId 不和上面的分頁籤重複
        button(commissionId(ownerId, "board", tab, page - 1, "prev"), "上一頁").setDisabled(page <= 0),
        button(commissionId(ownerId, "board", tab, page + 1, "next"), "下一頁").setDisabled(page >= pages - 1),
      ),
    );
  }
  return container;
}

export function buildAnnouncement(doc: CommissionDoc): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(
      text(`📌 <@${doc.requesterId}> 發了委託：${commissionTitle(doc)}　酬金 ${coins(doc.reward)}`),
    )
    .addActionRowComponents(row(button(OPEN_BOARD_ID, "看委託版").setEmoji("📋")));
}

export function buildConfirmView(body: string, confirmId: string, backId: string, disabled = false): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(body))
    .addActionRowComponents(
      row(
        button(confirmId, "確定接單", ButtonStyle.Success).setDisabled(disabled),
        button(backId, "回委託版"),
      ),
    );
}

export const rewardHint = () =>
  `${cfg().minReward.toLocaleString()}～${cfg().maxReward.toLocaleString()}`;
