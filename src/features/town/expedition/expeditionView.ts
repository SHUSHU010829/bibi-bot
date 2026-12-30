// 遠征的畫面。徵棒次與結算是公開訊息，列表與出發前確認只有自己看得到。
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  StringSelectMenuBuilder,
} from "discord.js";
import { dungeon, town } from "../../../config";
import { COIN_EMOJI } from "../../../constants/coin";
import type { ExpeditionDoc, ExpeditionLeg, ExpeditionTactic, GearKey } from "../../../types/db";
import { TOWN_COLOR, OK_COLOR, text, divider, relTime } from "../uiCommon";
import { JOBS } from "../jobs/jobRules";
import { gearLabel, gearLine, GEAR } from "../jobs/gearLabels";
import { themeHint } from "../sortie/dungeonRun";
import { fieldLabel } from "../sortie/labels";
import { cfg, conditionDef, relayBonus, tacticDesc, CONDITIONS, TACTICS } from "./expeditionRules";
import { canAttachMap, legFee, mapWon, type Choice, type LegResult, type Settlement } from "./expeditionService";

export const EXPEDITION_PREFIX = "expedition_";
export const expeditionId = (ownerId: string, ...parts: string[]) => `${EXPEDITION_PREFIX}${ownerId}_${parts.join("_")}`;

export const choiceParts = (c: Choice) => [c.tactic, c.food ?? "-", c.kit ?? "-", String(c.floor ?? "-"), String(c.leg)];

const pct = (v: number) => `${Math.round(v * 100)}%`;
const signed = (v: number) => (v >= 0 ? `+${pct(v)}` : `−${pct(-v)}`);
const button = (id: string, label: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);

const themeName = (id: string) =>
  (dungeon.themes as { id: string; name: string }[]).find((t) => t.id === id)?.name || "地城";
const title = (doc: ExpeditionDoc) => `${themeName(doc.theme)}遠征（${doc.depth}F）`;

export function conditionLine(doc: ExpeditionDoc, index: number): string {
  const key = doc.conditions[index];
  const def = conditionDef(key);
  const notes: string[] = [];
  if (def.boost) notes.push(`怪物強 ${pct(def.boost)}`);
  if (def.coinMult) notes.push(`金幣收穫 ×${def.coinMult}`);
  if (def.rare) notes.push("這一棒就能出稀有素材");
  if (def.counter) {
    const job = JOBS[def.counter];
    notes.push(`${job.emoji} ${job.name}${def.boost ? "不受影響且" : ""}多拿 ${pct(def.counterYield ?? 0)}`);
  }
  return `${CONDITIONS[key].emoji} **${CONDITIONS[key].name}**${notes.length ? `：${notes.join("，")}` : ""}`;
}

const legLine = (leg: ExpeditionLeg, index: number) =>
  `${leg.won ? "✅" : "💥"} 第 ${index + 1} 棒 <@${leg.userId}>　${TACTICS[leg.tactic].emoji} ${TACTICS[leg.tactic].name}`;

function summary(doc: ExpeditionDoc): string {
  const lines = [`**${title(doc)}**　隊長 <@${doc.leaderId}>`, `-# 掉落：${themeHint(doc.theme)}`, ...doc.legs.map(legLine)];
  if (doc.map_by && doc.legs.length <= 1) {
    lines.push(`🗺️ 隊長附了藏寶圖：第 2 棒是寶藏室，打贏全隊每人多 ${cfg().mapCoins.toLocaleString()} ${COIN_EMOJI}，隊長再多 ${cfg().mapOwnerCoins.toLocaleString()}`);
  }
  const next = doc.legs.length;
  if (next < cfg().legs) {
    lines.push(`▶️ 第 ${next + 1} 棒：${conditionLine(doc, next)}`);
    if (doc.revealed) {
      for (let i = next + 1; i < cfg().legs; i += 1) lines.push(`-# 第 ${i + 1} 棒：${conditionLine(doc, i)}`);
    }
    lines.push(
      `-# ${relTime(doc.expires_at.getTime())} ${next ? "截止" : "前沒人打第一棒就取消"}　·　一棒 ${town.actionPoints.tripCost} 行動力＋裝備費（照你打的樓層，最多 ${legFee(doc.depth).toLocaleString()}）`,
    );
  }
  return lines.join("\n");
}

export function buildRecruit(doc: ExpeditionDoc): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(`## 🗺️ 遠征徵棒\n${summary(doc)}`))
    .addActionRowComponents(row(button(expeditionId("0", "join", doc.exp_id), "接下一棒", ButtonStyle.Primary).setEmoji("🏃")));
}

export function buildList(
  ownerId: string,
  docs: ExpeditionDoc[],
  gear: Partial<Record<GearKey, number>>,
  maps: number,
  notice?: string,
): ContainerBuilder {
  const container = new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(
      text(
        `## 🗺️ 接力遠征${notice ? `\n${notice}` : ""}\n-# 三棒走完一起分。打輸只扣那一棒的收穫；不同人接力最多 +${pct(cfg().relayBonus[cfg().relayBonus.length - 1])}。`,
      ),
    );
  if (!docs.length) container.addTextDisplayComponents(text("-# 目前沒有進行中的遠征，開一團吧。"));
  for (const doc of docs) {
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(summary(doc)))
      .addActionRowComponents(
        row(
          button(expeditionId(ownerId, "prep", doc.exp_id), "接下一棒", ButtonStyle.Primary),
          ...(maps > 0 && canAttachMap(doc, ownerId)
            ? [button(expeditionId(ownerId, "map", doc.exp_id), `附藏寶圖（有 ${maps} 張）`).setEmoji("🗺️")]
            : []),
        ),
      );
  }
  return container
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`🎒 ${gearLine(gear)}`))
    .addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(expeditionId(ownerId, "open"))
          .setPlaceholder("開一支遠征（開團免費）")
          .addOptions(
            cfg().depths.map((depth) => ({
              value: String(depth),
              label: `${depth}F 遠征`,
              description: `每一棒裝備費 ${legFee(depth).toLocaleString()}`,
            })),
          ),
      ),
    )
    .addActionRowComponents(
      row(
        button(expeditionId(ownerId, "buy", "ration"), `買乾糧（${town.jobs.npc.ration.toLocaleString()}）`).setEmoji(GEAR.ration.emoji),
        button(expeditionId(ownerId, "buy", "toolbox"), `買工具箱（${town.jobs.npc.toolbox.toLocaleString()}）`).setEmoji(GEAR.toolbox.emoji),
        button(`town_${ownerId}_home`, "回鎮上"),
      ),
    );
}

export function buildPrep(
  ownerId: string,
  doc: ExpeditionDoc,
  choice: Choice,
  {
    floor,
    reach,
    winRate,
    boost,
    countered,
    tactics,
    gear,
    notice,
  }: {
    floor: number;
    reach: number;
    winRate: number;
    boost: number;
    countered: boolean;
    tactics: ExpeditionTactic[];
    gear: Partial<Record<GearKey, number>>;
    notice?: string;
  },
): ContainerBuilder {
  const index = doc.legs.length;
  const id = (action: string) => expeditionId(ownerId, action, doc.exp_id, ...choiceParts(choice));
  const lines = [
    `## 🏃 第 ${index + 1} 棒　${title(doc)}`,
    ...(notice ? [notice] : []),
    conditionLine(doc, index),
    `你打 **${floor}F**，3 場連戰。怪物加成 **${signed(boost)}**，三連勝機率 **${pct(winRate)}**。`,
    `-# 打輸只保留這一棒收穫的 ${pct(cfg().failKeepPct)}。`,
  ];
  if (countered) lines.push("✨ 你的職業剋制這段路況。");
  if (floor < reach) lines.push(`-# 自選淺樓層：裝備費和收穫照 ${floor}F 算，這一棒不出稀有素材。`);
  else if (floor < doc.depth) lines.push(`-# 這是 ${doc.depth}F 的團，你的收穫照 ${floor}F 算。`);
  const container = new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(lines.join("\n")))
    .addSeparatorComponents(divider());
  if (reach > 1) {
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(id("floor"))
          .setPlaceholder("要打幾樓")
          .addOptions(
            Array.from({ length: reach }, (_, i) => reach - i).map((f) => ({
              value: String(f),
              label: `打 ${f}F`,
              description: `裝備費 ${legFee(f).toLocaleString()}${f < reach ? "，不出稀有素材" : ""}`,
              default: f === floor,
            })),
          ),
      ),
    );
  }
  return container
    .addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(id("tactic"))
          .setPlaceholder("選戰術")
          .addOptions(
            tactics.map((key) => ({
              value: key,
              label: TACTICS[key].name,
              emoji: TACTICS[key].emoji,
              description: tacticDesc(key),
              default: key === choice.tactic,
            })),
          ),
      ),
    )
    .addTextDisplayComponents(
      text(
        `🎒 ${gearLine(gear)}\n-# 帶上：${[choice.food, choice.kit].filter(Boolean).map((k) => `${gearLabel(k!)}（${GEAR[k!].effect}）`).join("、") || "什麼都不帶"}`,
      ),
    )
    .addActionRowComponents(
      row(
        button(id("food"), choice.food ? `便當：${GEAR[choice.food].name}` : "便當：不帶").setEmoji("🍱"),
        button(id("kit"), choice.kit ? `工具：${GEAR[choice.kit].name}` : "工具：不帶").setEmoji("🧰"),
      ),
    )
    .addActionRowComponents(
      row(
        button(id("go"), `出發（${town.actionPoints.tripCost} 行動力＋${legFee(floor).toLocaleString()}）`, ButtonStyle.Success),
        button(expeditionId(ownerId, "list"), "回遠征列表"),
      ),
    );
}

const haulText = (items: Record<string, number>, coins: number) => {
  const parts = Object.entries(items).map(([field, qty]) => `${fieldLabel(field)} ×${qty}`);
  if (coins > 0) parts.push(`${coins.toLocaleString()} ${COIN_EMOJI}`);
  return parts.join("　") || "（空手）";
};

/** 一棒打完的公開戰報 */
export function buildLegReport(result: LegResult): ContainerBuilder {
  const { doc, leg } = result;
  const container = new ContainerBuilder()
    .setAccentColor(leg.won ? OK_COLOR : TOWN_COLOR)
    .addTextDisplayComponents(
      text(`## 🗺️ ${title(doc)}\n${legLine(leg, doc.legs.length - 1)}\n${leg.report.join("\n")}`),
    );
  const bonus = [
    Object.keys(leg.bonus.items).length || leg.bonus.coins ? `\n剋制加給：${haulText(leg.bonus.items, leg.bonus.coins)}` : "",
    leg.held ? `\n開路獎勵：${haulText(leg.held.items, leg.held.coins)}（下一棒打贏才入帳）` : "",
  ].join("");
  container.addTextDisplayComponents(text(`帶到：${haulText(leg.items, leg.coins)}${bonus}`));
  if (doc.legs.length < cfg().legs) {
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(text(summary(doc)))
      .addActionRowComponents(row(button(expeditionId("0", "join", doc.exp_id), "接下一棒", ButtonStyle.Primary).setEmoji("🏃")));
  }
  return container;
}

export function buildResult({ doc, payouts, mentors }: Settlement): ContainerBuilder {
  const bonus = relayBonus(doc.legs);
  const head = [`## 🏁 ${title(doc)}結束`, ...doc.legs.map(legLine)];
  doc.legs.forEach((leg, i) => {
    if (leg.held) head.push(`-# 第 ${i + 1} 棒的開路獎勵：${doc.legs[i + 1]?.won ? "入帳" : "下一棒沒打贏，落空"}`);
  });
  if (mapWon(doc)) head.push(`-# 🗺️ 寶藏室打贏，每人多 ${cfg().mapCoins.toLocaleString()} ${COIN_EMOJI}，出圖的隊長再多 ${cfg().mapOwnerCoins.toLocaleString()}（已算在下面）`);
  else if (doc.map_by && doc.legs.length > 1) head.push("-# 🗺️ 寶藏室沒打贏，寶藏落空");
  if (bonus) head.push(`-# 接力加成 +${pct(bonus)}`);
  const lines = payouts.map(
    (p) => `<@${p.userId}>${mentors.includes(p.userId) ? `（帶人 +${pct(cfg().mentorBonus)}）` : ""}\n${haulText(p.items, p.coins)}`,
  );
  return new ContainerBuilder()
    .setAccentColor(OK_COLOR)
    .addTextDisplayComponents(text(head.join("\n")))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(lines.join("\n").slice(0, 3500)));
}
