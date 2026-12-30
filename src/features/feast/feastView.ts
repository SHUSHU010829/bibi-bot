import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import { feast as cfg } from "../../config";
import { COIN_EMOJI } from "../../constants/coin";
import type { FeastDoc } from "../../types/db";
import { OK_COLOR, divider, errorContainer, relTime, text } from "../town/uiCommon";
import { feastOpenAt } from "./access";
import { dishesOf, tierOf, tiers, unlockedDishes, upgradeOf, type Overview, type Serving, type Tier } from "./feastService";

export const FEAST_PREFIX = "feast_";
/** 公告上的按鈕誰都能按 */
export const ANYONE = "0";
const FEAST_COLOR = 0xe07a3f;
const NAMES_SHOWN = 20;
const MEDALS = ["🥇", "🥈", "🥉"];
const n = (v: number) => v.toLocaleString();
const mention = (userId: string) => `<@${userId}>`;

const button = (ownerId: string, action: string, label: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(`${FEAST_PREFIX}${ownerId}_${action}`).setLabel(label).setStyle(style);
const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);
const seatsText = (tier: Tier) => (tier.seats ? `${tier.seats} 個位子` : "位子不限");
const menuText = (tier: Tier) => dishesOf(tier).map((d) => `${d.need} 人：${d.label}`).join("　");

export function notOpenYet() {
  const at = feastOpenAt();
  return errorContainer(
    "還沒開始營業",
    at && at > Date.now() ? `<t:${Math.floor(at / 1000)}:F> 開張（${relTime(at)}）。` : "請客目前還不能用。",
    "想撒錢可以先用 /紅包。",
  );
}

export function buildPanel(userId: string, overview: Overview): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(FEAST_COLOR)
    .addTextDisplayComponents(
      text(
        `# 🍲 我請客\n出錢開一桌，大家按按鈕入座，人越多菜越好。你有 **${n(overview.balance)}** ${COIN_EMOJI}\n` +
          `-# 開席 ${cfg.durationMinutes / 60} 小時，每人每天最多入座 ${cfg.dailySeats} 次。花掉的錢不會退。`,
      ),
    );
  for (const tier of tiers) {
    const wait = overview.busyUntil[tier.id];
    const poor = overview.balance < tier.price;
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(
        text(
          `**${tier.emoji} ${tier.name}**　${n(tier.price)} ${COIN_EMOJI}　${seatsText(tier)}\n${menuText(tier)}` +
            (tier.hostTitle ? `\n-# 可以取桌名，你拿到 ${tier.hostTitle.days} 天稱號` : "") +
            (wait ? `\n⏳ 剛開過一桌，${relTime(wait)} 可以再開` : ""),
        ),
      )
      .addActionRowComponents(
        row(
          button(
            userId,
            `pick_${tier.id}`,
            wait ? "還要等一下" : poor ? `還差 ${n(tier.price - overview.balance)}` : `開${tier.name}`,
            ButtonStyle.Primary,
          ).setDisabled(!!wait || poor),
        ),
      );
  }
  if (overview.open.length) {
    container.addSeparatorComponents(divider()).addTextDisplayComponents(
      text(
        `**正在開席**\n${overview.open
          .map((d) => {
            const link = d.messageId ? `[過去坐](https://discord.com/channels/${d.guildId}/${d.channelId}/${d.messageId})` : "";
            return `${titleOf(d)}　${d.seats.length} 人　${relTime(d.closes_at.getTime())} 散席　${link}`;
          })
          .join("\n")}`,
      ),
    );
  }
  container.addSeparatorComponents(divider()).addTextDisplayComponents(
    text(
      overview.board.length
        ? `**本週金主**\n${overview.board.map((b, i) => `${MEDALS[i] || "・"} ${mention(b.userId)}　${n(b.amount)}`).join("\n")}`
        : "**本週金主**\n-# 還沒有人請客，第一桌就是榜首。",
    ),
  );
  return container;
}

export function buildOpenConfirm(userId: string, tier: Tier, balance: number): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(FEAST_COLOR)
    .addTextDisplayComponents(
      text(
        `### ${tier.emoji} 開一桌${tier.name}？\n` +
          `花 **${n(tier.price)}** ${COIN_EMOJI}，剩 ${n(balance - tier.price)}。${seatsText(tier)}。\n${menuText(tier)}\n` +
          `-# 公告會貼在這個頻道，開席後不能取消，也不會退錢。`,
      ),
    )
    .addActionRowComponents(
      row(
        tier.customName
          ? button(userId, `name_${tier.id}`, "取桌名並開席", ButtonStyle.Success)
          : button(userId, `open_${tier.id}`, `付 ${n(tier.price)} 開席`, ButtonStyle.Success),
        button(userId, "panel", "返回"),
      ),
    );
}

export function buildNameModal(userId: string, tier: Tier): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(`${FEAST_PREFIX}${userId}_open_${tier.id}`)
    .setTitle(`${tier.name}：付 ${n(tier.price)} 開席`)
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("table")
          .setLabel("桌名（留空就用你的名字）")
          .setPlaceholder("例：阿嬤的八十大壽")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(cfg.tableNameMaxLength)
          .setRequired(false),
      ),
    );
}

function titleOf(doc: FeastDoc): string {
  const tier = tierOf(doc.tier)!;
  return `${tier.emoji} **${doc.table_name ? `「${doc.table_name}」` : ""}${tier.name}**`;
}

/** 公開的那一桌，入座、加菜、散席都改同一則 */
export function buildTable(doc: FeastDoc): ContainerBuilder {
  const tier = tierOf(doc.tier)!;
  const closed = doc.status === "closed" || doc.closes_at.getTime() <= Date.now();
  const full = tier.seats !== null && doc.seats.length >= tier.seats;
  const unlocked = new Set(unlockedDishes(doc).map((d) => d.id));
  const more = doc.seats.length - NAMES_SHOWN;
  const container = new ContainerBuilder()
    .setAccentColor(FEAST_COLOR)
    .addTextDisplayComponents(
      text(
        `## ${titleOf(doc)}\n${doc.sponsors.map((s) => mention(s.userId)).join("、")} 請客` +
          (closed ? "，已經散席，謝謝招待！" : `，${relTime(doc.closes_at.getTime())} 散席`),
      ),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        dishesOf(tier)
          .map((d) =>
            unlocked.has(d.id)
              ? `✅ ${d.label}`
              : `${closed ? "▫️" : "🔥"} ${d.label}　${closed ? `要 ${d.need} 人` : `再 ${d.need - doc.seats.length} 人上菜`}`,
          )
          .join("\n"),
      ),
    )
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      text(
        `**在座 ${doc.seats.length}${tier.seats ? `/${tier.seats}` : ""} 人**\n` +
          (doc.seats.length
            ? doc.seats
                .slice(-NAMES_SHOWN)
                .map((s) => mention(s.userId))
                .join("、") + (more > 0 ? `，還有 ${more} 人` : "")
            : "-# 還沒有人坐，第一個來的先挑位子。"),
      ),
    );
  if (closed) return container;
  const buttons = [button(ANYONE, `sit_${doc.feast_id}`, full ? "坐滿了" : "入座", ButtonStyle.Success).setDisabled(full)];
  const next = upgradeOf(doc);
  if (next) buttons.push(button(ANYONE, `add_${doc.feast_id}`, `加菜升${next.tier.name}（${n(next.cost)}）`));
  return container
    .addActionRowComponents(row(...buttons))
    .addTextDisplayComponents(text("-# 菜在解鎖時自動發給在座的人，晚來的人也拿得到已經上的菜。"));
}

export function buildUpgradeConfirm(userId: string, doc: FeastDoc, balance: number): ContainerBuilder {
  const { tier, cost } = upgradeOf(doc)!;
  const added = dishesOf(tier).filter((d) => !tierOf(doc.tier)!.dishes.includes(d.id));
  return new ContainerBuilder()
    .setAccentColor(FEAST_COLOR)
    .addTextDisplayComponents(
      text(
        `### 🍽️ 加菜升級成${tier.name}？\n` +
          `補差價 **${n(cost)}** ${COIN_EMOJI}，剩 ${n(balance - cost)}。\n` +
          `位子變成 ${tier.seats ?? "不限"}，多一道 ${added.map((d) => `${d.label}（${d.need} 人）`).join("、")}。\n` +
          `-# 你的名字會跟主人一起掛在桌上。這桌 ${relTime(doc.closes_at.getTime())} 散席，加菜不會延長，也不會退錢。`,
      ),
    )
    .addActionRowComponents(row(button(userId, `addok_${doc.feast_id}`, `付 ${n(cost)} 加菜`, ButtonStyle.Success)));
}

export const buildOpened = (doc: FeastDoc) =>
  new ContainerBuilder().setAccentColor(OK_COLOR).addTextDisplayComponents(
    text(`### ✅ 開席了\n${titleOf(doc)} 已經貼在頻道，吆喝大家來坐吧。\n-# 你自己也可以入座。`),
  );

export const buildUpgraded = (doc: FeastDoc) =>
  new ContainerBuilder().setAccentColor(OK_COLOR).addTextDisplayComponents(
    text(`### ✅ 加菜成功\n這桌升級成 ${titleOf(doc)}，你的名字也掛上去了。`),
  );

export function buildSeated(userId: string, doc: FeastDoc, servings: Serving[]): ContainerBuilder {
  const mine = servings.filter((s) => s.userIds.includes(userId));
  const got = mine.filter((s) => !s.missed.includes(userId)).map((s) => s.dish.label);
  const missed = mine.filter((s) => s.missed.includes(userId)).map((s) => s.dish.label);
  const next = dishesOf(tierOf(doc.tier)!).find((d) => doc.seats.length < d.need);
  return new ContainerBuilder().setAccentColor(OK_COLOR).addTextDisplayComponents(
    text(
      `### 🥢 你入座了\n` +
        (got.length ? `你拿到 ${got.join("、")}。\n` : "") +
        (missed.length ? `${missed.join("、")} 已經拿滿，這份沒拿到。\n` : "") +
        (next ? `再 ${next.need - doc.seats.length} 人就上「${next.label}」，會自動發給你。` : "菜都上完了，慢慢吃。"),
    ),
  );
}

/** 菜剛解鎖時在頻道說一聲 */
export function buildServed(doc: FeastDoc, servings: Serving[]): ContainerBuilder | null {
  const fresh = servings.filter((s) => s.first);
  if (!fresh.length) return null;
  return new ContainerBuilder()
    .setAccentColor(OK_COLOR)
    .addTextDisplayComponents(
      text(fresh.map((s) => `🍽️ 坐滿 ${s.dish.need} 人，上菜了！在座 ${doc.seats.length} 人每人一份 **${s.dish.label}**`).join("\n")),
    );
}
