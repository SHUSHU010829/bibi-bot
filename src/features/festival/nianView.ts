import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SectionBuilder,
  StringSelectMenuBuilder,
  type Client,
} from "discord.js";
import { festival } from "../../config";
import type { NianActionDoc, NianNightDoc, NianNightResult } from "../../types/db";
import * as clock from "./clock";
import * as rules from "./nianRules";
import * as service from "./nianService";
import { COLOR, OK_COLOR, absTime, divider, eligibilityText, errorContainer, relTime, text } from "./ui";

const cfg = festival.nian;

const gateDef = (key: string) => cfg.gates.find((g) => g.key === key);
const itemDef = (key: string) => cfg.items.find((i) => i.key === key);
const gateLabel = (key: string) => `${gateDef(key)?.emoji ?? ""}${gateDef(key)?.name ?? "未知的門"}`;
const itemLabel = (key: string) => `${itemDef(key)?.emoji ?? ""}${itemDef(key)?.name ?? "未知的東西"}`;

/** 選單 label 吃不了自訂 emoji 語法，所以句子裡只放名稱 */
export function clueText(statement: string): string {
  const [left, right] = statement.split(":");
  if (left === "gate") return `牠今晚不走${gateDef(right)?.name}`;
  if (left === "item") return `牠今晚不怕${itemDef(right)?.name}`;
  return `${gateDef(left)?.name}那隻不怕${itemDef(right)?.name}`;
}

const granaryBar = (n: number) => "🌾".repeat(n) + "▫️".repeat(Math.max(0, cfg.granaryMax - n));
const sum = (record: Record<string, number>) => Object.values(record).reduce((a, b) => a + b, 0);

const row = (...buttons: ButtonBuilder[]) => new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);
const button = (id: string, label: string, emoji: string, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setEmoji(emoji).setStyle(style);
const openButton = (label: string) => row(button("nian_open", label, "🧨", ButtonStyle.Danger));

// ── 面板 ───────────────────────────────────────────────
export function closedContainer(): ContainerBuilder {
  const openMs = clock.parseLocal(cfg.openAt);
  return clock.now() < openMs
    ? errorContainer("年獸還沒來", `活動在 ${absTime(openMs)} 開始。`, "先存一點煤炭、紅蘿蔔或鐵礦，到時候用得上。")
    : errorContainer("年獸已經走了", "今年的年獸圍鎮結束了。", "元宵有燈謎大會，用 /燈謎 看看。");
}

function choiceText(action: NianActionDoc): string {
  if (action.choice === "attack" && action.aim) {
    return `⚔️ **打年獸**：對${gateLabel(action.aim.gate)}丟${itemLabel(action.aim.item)}，共 ${rules.throwsOf(action)} 份`;
  }
  if (action.choice === "watch") return "🕯️ **守更**：明晚年獸血量少 1";
  if (action.choice === "repair") return `🔨 **修糧倉**：湊滿 ${cfg.repairNeed} 人就補回一格`;
  return "還沒決定。今晚只能選一件事做。";
}

function aimSelect(night: number, action: NianActionDoc) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`nian_aim_${night}`)
      .setPlaceholder("⚔️ 打年獸：選哪個門、丟什麼")
      .addOptions(
        cfg.gates.flatMap((g) =>
          cfg.items.map((i) => ({
            label: `${g.name}丟${i.name}`,
            value: `${g.key}:${i.key}`,
            emoji: i.emoji,
            default: action.choice === "attack" && action.aim?.gate === g.key && action.aim.item === i.key,
          })),
        ),
      ),
  );
}

function checkSelect(night: number, material: (typeof cfg.materials)[number]) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`nian_check_${night}`)
      .setPlaceholder(`🔍 查驗一句線索的真假（花${material.name} ×${material.qty}）`)
      .addOptions(rules.allStatements(night).map((s) => ({ label: clueText(s), value: s }))),
  );
}

function finalGateLines(night: NianNightDoc, actions: readonly NianActionDoc[]): string {
  return cfg.gates
    .map((g) => {
      const aimed = actions
        .filter((a) => a.choice === "attack" && a.aim?.gate === g.key)
        .reduce((s, a) => s + rules.throwsOf(a), 0);
      return `${gateLabel(g.key)}　血量 ${night.gateHp[g.key]}・目前瞄準 ${aimed} 份`;
    })
    .join("\n");
}

export const settlingContainer = () =>
  errorContainer("昨晚還在結算", "結算完才會開始今晚。", "大約一分鐘後再打開面板。");

export async function panel(client: Client, guildId: string, userId: string): Promise<ContainerBuilder> {
  const ms = clock.now();
  const window = rules.nightAt(ms);
  if (!window) return closedContainer();

  const { night } = window;
  const final = rules.isFinalNight(night);
  const [doc, actions, settled] = await Promise.all([
    service.ensureNight(client, guildId, night),
    service.getActions(client, guildId, night),
    service.settledNights(client, guildId),
  ]);
  if (!doc) return settlingContainer();
  const action = actions.find((a) => a.userId === userId);
  const locked = ms >= window.lockMs;
  const acted = actions.filter((a) => a.choice).length;

  const container = new ContainerBuilder()
    .setAccentColor(COLOR)
    .addTextDisplayComponents(
      text(
        `# 👹 年獸圍鎮　第 ${night}／${cfg.nights} 晚\n` +
          `${relTime(window.endMs)} 來襲　・　血量 **${sum(doc.gateHp)}** 份　・　糧倉 ${granaryBar(service.granaryOf(settled))}\n` +
          `-# 今晚 ${actions.length} 人拿了線索，${acted} 人決定好要做什麼`,
      ),
    )
    .addSeparatorComponents(divider());

  if (final) {
    container
      .addTextDisplayComponents(
        text(`**最後一晚，三個門同時被攻，每隻怕的東西都不一樣。**\n${finalGateLines(doc, actions)}`),
      )
      .addSeparatorComponents(divider());
  }

  if (locked) {
    container.addTextDisplayComponents(
      text(
        `🔒 **年獸就在門外，不能再調整了**\n${action ? choiceText(action) : "你今晚沒有參加。"}\n-# ${relTime(window.endMs)} 公布結果`,
      ),
    );
    return container;
  }

  if (!action) {
    container
      .addTextDisplayComponents(
        text(
          final
            ? "每個人會拿到一條線索，跟大家交換，拼出每個門的年獸怕什麼。"
            : "年獸今晚只走一個門，也只怕一樣東西。每個人會拿到一條線索，跟大家交換才拼得出答案。",
        ),
      )
      .addActionRowComponents(row(button(`nian_join_${night}`, "參加，拿今晚的線索", "📜", ButtonStyle.Danger)));
    return container;
  }

  const clue = text(
    `**你的線索**\n📜 「${clueText(action.clue)}」` +
      (night >= cfg.fakeFromNight ? "\n-# 今晚的線索裡混了一條假的，你這條也可能是" : ""),
  );
  if (action.sharedAt) container.addTextDisplayComponents(clue);
  else {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(clue)
        .setButtonAccessory(button(`nian_share_${night}`, "分享到頻道", "🗣️", ButtonStyle.Primary)),
    );
  }

  if (night >= cfg.fakeFromNight) {
    if (action.checked) {
      const { statement, truth, materialKey } = action.checked;
      const paid = service.materialDef(materialKey);
      container.addTextDisplayComponents(
        text(
          `🔍 你查過「${clueText(statement)}」：**${truth ? "真的" : "假的"}**` +
            (paid ? `\n-# 花了${paid.name} ×${paid.qty}` : ""),
        ),
      );
    } else {
      container.addActionRowComponents(checkSelect(night, await service.checkMaterial(client, { guildId, userId })));
    }
  }

  container
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`**今晚做什麼**\n${choiceText(action)}`))
    .addActionRowComponents(aimSelect(night, action));

  if (action.choice === "attack") {
    const left = cfg.extraThrows - action.extra;
    if (left > 0) {
      container
        .addTextDisplayComponents(text(`-# 還能花材料多丟 ${left} 份`))
        .addActionRowComponents(
          row(
            ...cfg.materials.map((m) =>
              button(`nian_add_${night}_${m.key}`, `多丟 1 份（${m.name} ×${m.qty}）`, m.emoji),
            ),
          ),
        );
    }
  }

  const support = [button(`nian_repair_${night}`, "修糧倉", "🔨")];
  if (!final) support.unshift(button(`nian_watch_${night}`, "守更", "🕯️"));
  if (action.extra === 0) container.addActionRowComponents(row(...support, button(`nian_refresh_${night}`, "重新整理", "🔄")));
  else container.addActionRowComponents(row(button(`nian_refresh_${night}`, "重新整理", "🔄")));
  container.addTextDisplayComponents(text(`-# ${absTime(window.lockMs)} 前都可以改\n-# 寶箱要守城滿 ${cfg.rewards.minNights} 晚，並且${eligibilityText}`));
  return container;
}

export function failContainer(res: Extract<service.ActResult, { ok: false }>): ContainerBuilder {
  switch (res.reason) {
    case "closed":
      return closedContainer();
    case "stale":
      return errorContainer("這是前一晚的面板", "年獸已經換了一晚，線索和答案都不同了。", "用 /年獸 打開今晚的面板。");
    case "settling":
      return settlingContainer();
    case "locked":
      return errorContainer("來不及了", `開打前 ${cfg.lockMinutesBefore} 分鐘就不能再調整。`, "等結果公布，下一晚馬上接著開始。");
    case "not_joined":
      return errorContainer("還沒參加今晚", "要先拿線索才能行動。", "用 /年獸 打開面板，按「參加」。");
    case "committed":
      return errorContainer("材料已經丟出去了", "你今晚花材料多丟了幾份，不能改做別的事。", "還是可以換門或換丟的東西。");
    case "max_extra":
      return errorContainer("丟滿了", `每晚最多多丟 ${cfg.extraThrows} 份。`, "找朋友一起出手吧。");
    case "need_aim":
      return errorContainer("還沒選目標", "要先選哪個門、丟什麼。", "用上面的選單選好再加。");
    case "checked":
      return errorContainer("今晚查過了", "每人每晚只能查驗一條線索。", "把查到的結果告訴大家，請別人查另一條。");
    case "no_check":
      return errorContainer("還不用查驗", `第 ${cfg.fakeFromNight} 晚起才會混入假線索。`, "現在的線索都是真的。");
    case "final_watch":
      return errorContainer("今晚不用守更", "這是最後一晚，沒有明晚了。", "去打年獸或修糧倉。");
    case "no_material": {
      const material = service.materialDef(res.materialKey ?? "");
      return errorContainer(
        "材料不足",
        material ? `${material.emoji}${material.name}：需要 ${res.need}，你有 ${res.have}` : "材料不夠。",
        "煤炭和鐵礦用 /挖礦，紅蘿蔔用 /農場。每晚免費的那份不用材料。",
      );
    }
  }
}

// ── 公告 ───────────────────────────────────────────────
export function openAnnouncement(night: NianNightDoc, granary: number, previous: NianNightResult | null): ContainerBuilder {
  const window = rules.nightWindow(night.night);
  const final = rules.isFinalNight(night.night);
  const lines = [
    `年獸血量 **${sum(night.gateHp)}** 份　・　糧倉 ${granaryBar(granary)}`,
    `${absTime(window.endMs)} 來襲`,
  ];
  if (previous?.watchers) {
    lines.push(`🕯️ 昨晚有人守更，血量少了 ${Math.min(cfg.watchReduceMax, previous.watchers)}`);
  }
  if (night.night === 1) lines.push("", "每人拿一條線索，在頻道交換，拼出牠走哪個門、怕什麼東西。第一晚一定守得住，先練習。", `-# 守城滿 ${cfg.rewards.minNights} 晚有稱號和寶箱，寶箱要${eligibilityText}才能領`);
  if (night.night === cfg.fakeFromNight) lines.push("", "⚠️ **從今晚起，線索裡會混進一條假的。** 可以花材料查驗。");
  if (final) lines.push("", "🔥 **最後一晚：三個門同時被攻，每隻怕的東西都不一樣。** 守住越多門，寶箱越大。");
  return new ContainerBuilder()
    .setAccentColor(COLOR)
    .addTextDisplayComponents(text(`# 👹 年獸圍鎮　第 ${night.night}／${cfg.nights} 晚`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(lines.join("\n")))
    .addActionRowComponents(openButton("參加今晚守城"));
}

export function bulletinAnnouncement(night: number, clues: readonly string[]): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(COLOR)
    .addTextDisplayComponents(
      text(
        `### 📌 鎮上布告欄\n沒人拿到的線索貼出來了：\n${clues.map((c) => `- ${clueText(c)}`).join("\n")}` +
          (night >= cfg.fakeFromNight ? "\n-# 假的那條也可能在這裡" : ""),
      ),
    )
    .addActionRowComponents(openButton("調整今晚的行動"));
}

export function settleAnnouncement(night: NianNightDoc, result: NianNightResult): ContainerBuilder {
  const gates = Object.keys(night.answer)
    .map((g) => {
      const held = result.heldGates.includes(g);
      return `${held ? "✅" : "💥"} ${gateLabel(g)}・怕${itemLabel(night.answer[g])}　打中 ${result.hits[g]}／${night.gateHp[g]} 份`;
    })
    .join("\n");
  const title = result.held
    ? night.night === 1
      ? "第一晚守住了"
      : "守住了"
    : "年獸闖進來了";
  const crew = `⚔️ ${result.attackers} 人出手　🕯️ ${result.watchers} 人守更　🔨 ${result.repairers} 人修糧倉`;
  return new ContainerBuilder()
    .setAccentColor(result.held ? OK_COLOR : COLOR)
    .addTextDisplayComponents(text(`# ${result.held ? "🎆" : "👹"} 第 ${night.night} 晚：${title}`))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(`${gates}\n${crew}\n糧倉 ${granaryBar(result.granaryAfter)}`));
}

const MAX_NAMES = 60;

export function finaleAnnouncement(summary: service.SeasonSummary, coins: number): ContainerBuilder {
  const { nights, wins, guardians } = summary;
  const names = guardians.slice(0, MAX_NAMES).map((id) => `<@${id}>`).join(" ");
  const more = guardians.length > MAX_NAMES ? ` 等 ${guardians.length} 人` : "";
  const board = wins >= cfg.rewards.boardWins;
  const body = [
    `守住 **${wins}／${nights.length}** 晚`,
    coins > 0
      ? `🎁 守城滿 ${cfg.rewards.minNights} 晚的人都有稱號「守歲人」，寶箱每人 **${coins.toLocaleString()} 幣**`
      : `糧倉空了，沒有寶箱。守城滿 ${cfg.rewards.minNights} 晚的人仍拿到稱號「守歲人」`,
  ];
  if (coins > 0) body.push(`-# 領寶箱要${eligibilityText}`);
  return new ContainerBuilder()
    .setAccentColor(OK_COLOR)
    .addTextDisplayComponents(text(board ? "# 🧨 爆竹紀念榜" : "# 🧨 年獸圍鎮結束"))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(text(body.join("\n")))
    .addTextDisplayComponents(text(guardians.length ? `${names}${more}` : "今年沒有人守滿門檻。"));
}
