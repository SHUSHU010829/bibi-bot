// 商隊與身分的畫面。公告與結算是公開訊息，其他只有自己看得到。
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  StringSelectMenuBuilder,
} from "discord.js";
import { COIN_EMOJI } from "../../../constants/coin";
import type { CaravanDoc, TownRole } from "../../../types/db";
import { TOWN_COLOR, OK_COLOR, ERROR_COLOR, text, divider, relTime } from "../uiCommon";
import { ROLES } from "../roles";
import { cfg } from "./settlement";
import { cargoChoices, type CaravanResult } from "./caravanService";

export const CARAVAN_PREFIX = "caravan_";
export const caravanId = (ownerId: string, ...parts: string[]) => `${CARAVAN_PREFIX}${ownerId}_${parts.join("_")}`;

const coins = (v: number) => `**${v.toLocaleString()}** ${COIN_EMOJI}`;
const pct = (v: number) => `${Math.round(v * 100)}%`;
const button = (id: string, label: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);

const summary = (doc: CaravanDoc) =>
  `🐪 <@${doc.ownerId}> 的商隊　貨款 ${doc.hidden ? "**密運**" : coins(doc.cargo)}${doc.escort_bonus ? `　·　護衛酬勞 +${pct(doc.escort_bonus)}` : ""}\n` +
  `${relTime(doc.departs_at.getTime())} 出發　·　${doc.recruit ? `護衛 ${doc.escorts.length}/${cfg().maxEscorts}` : "不招護衛"}`;

/** 公告與清單共用的加入按鈕；劫匪人數不公開，所以劫的按鈕永遠能按 */
const joinRow = (doc: CaravanDoc) =>
  row(
    button(caravanId("0", "escort", doc.caravan_id), "當護衛", ButtonStyle.Success)
      .setEmoji("🛡️")
      .setDisabled(!doc.recruit || doc.escorts.length >= cfg().maxEscorts),
    button(caravanId("0", "raid", doc.caravan_id), "埋伏劫道", ButtonStyle.Danger).setEmoji("🥷"),
  );

export function buildAnnouncement(doc: CaravanDoc): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(
      text(
        `${summary(doc)}\n-# 加入押 ${cfg().deposit.toLocaleString()}。護衛酬勞是貨款的 ${pct(cfg().escortPayPct)}（兩人平分）。劫匪限盜賊，名單到結算才公開。`,
      ),
    )
    .addActionRowComponents(joinRow(doc));
}

export function buildList(
  ownerId: string,
  docs: CaravanDoc[],
  notice?: string,
  maxCargo = cfg().maxCargo,
): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(`## 🐪 商隊${notice ? `\n${notice}` : ""}`));
  if (!docs.length) container.addTextDisplayComponents(text("-# 目前沒有等待出發的商隊。"));
  for (const doc of docs) {
    container.addSeparatorComponents(divider()).addTextDisplayComponents(text(summary(doc))).addActionRowComponents(joinRow(doc));
  }
  const options = cargoChoices(maxCargo).flatMap((cargo) =>
    [true, false].map((recruit) => ({
      value: `${cargo}:${recruit ? 1 : 0}`,
      label: `貨款 ${cargo.toLocaleString()}・${recruit ? "招護衛" : "不招護衛"}`,
    })),
  );
  return container
    .addSeparatorComponents(divider())
    .addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(caravanId(ownerId, "new")).setPlaceholder("發一支自己的商隊").addOptions(options.slice(0, 25)),
      ),
    )
    .addActionRowComponents(row(button(`town_${ownerId}_home`, "回鎮上")));
}

export function buildCreateConfirm(
  ownerId: string,
  cargo: number,
  recruit: boolean,
  fee: number,
  merchant = false,
  earnCap = cfg().weeklyEarnCap,
): ContainerBuilder {
  const c = cfg();
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(
      text(
        [
          `### 🐪 確定發商隊？`,
          `付出 ${coins(cargo + fee)}（貨款 ${cargo.toLocaleString()} + 出發費 ${fee.toLocaleString()}），公告後不能取消。`,
          `安全抵達收回貨款的 ${pct(c.escortedArrival)}（有護衛）或 ${pct(c.plainArrival)}（沒護衛）。`,
          recruit ? `護衛酬勞從到貨扣 ${pct(c.escortPayPct)}。` : "不招護衛，只靠運氣。",
          ...(merchant ? ["行商：有護衛上路就退你出發費。"] : []),
          `-# 利潤、護衛酬勞與劫商所得每週合計最多領 ${earnCap.toLocaleString()}。`,
        ].join("\n"),
      ),
    )
    .addActionRowComponents(
      row(
        button(caravanId(ownerId, "create", String(cargo), recruit ? "1" : "0"), "確定出資", ButtonStyle.Danger),
        button(caravanId(ownerId, "list"), "取消"),
      ),
    );
}

export function buildResult(result: CaravanResult): ContainerBuilder {
  const { doc, outcome, ownerPay, escortPays, raiderPays = [] } = result;
  const loot = (userId: string) => {
    const got = raiderPays.find((r) => r.userId === userId);
    return got ? `（淨賺 ${got.pay.toLocaleString()}${got.capped ? "，已到本週上限" : ""}）` : "";
  };
  const net = ownerPay - doc.cargo - doc.fee;
  const headline = outcome.raided
    ? "💥 商隊被劫了！"
    : outcome.npcRaided
      ? "🏴 路上遇到山賊，被搶走一部分貨"
      : "✅ 商隊安全抵達";
  const lines = [
    `### ${headline}`,
    `<@${doc.ownerId}> 收回 ${coins(ownerPay)}（${net >= 0 ? "賺" : "賠"} ${Math.abs(net).toLocaleString()}）`,
    escortPays.length
      ? `護衛：${escortPays.map((e) => `<@${e.userId}>${outcome.raided ? "（押金被搶）" : `（酬勞 ${e.pay.toLocaleString()}）`}`).join("、")}`
      : "護衛：無",
    doc.raiders.length
      ? `劫匪：${doc.raiders.map((r) => `<@${r.userId}>${outcome.raided ? loot(r.userId) : ""}`).join("、")}${outcome.raided ? "" : "　失手，押金沒收"}`
      : "劫匪：無",
  ];
  return new ContainerBuilder()
    .setAccentColor(outcome.raided || outcome.npcRaided ? ERROR_COLOR : OK_COLOR)
    .addTextDisplayComponents(text(lines.join("\n")));
}

export function buildRoleView(ownerId: string, current: TownRole | null, notice?: string): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(
      text(
        `## 🎭 本週身分${notice ? `\n${notice}` : ""}\n${current ? `你這週是 **${ROLES[current].emoji} ${ROLES[current].name}**，週一可以重選。` : "每週選一次。不選的話照原本規則：可以偷也可以追，但不能劫商隊。"}`,
      ),
    );
  for (const [key, role] of Object.entries(ROLES)) {
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(`**${role.emoji} ${role.name}**\n${role.can}。\n-# ${role.cost}。`))
      .addActionRowComponents(
        row(
          button(`townrole_${ownerId}_${key}`, `這週當${role.name}`, current === key ? ButtonStyle.Success : ButtonStyle.Secondary).setDisabled(!!current),
        ),
      );
  }
  return container.addSeparatorComponents(divider()).addActionRowComponents(row(button(`town_${ownerId}_home`, "回鎮上")));
}
