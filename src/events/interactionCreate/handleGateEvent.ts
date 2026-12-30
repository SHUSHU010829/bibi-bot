// 鎮口怪事。customId = gate_<pick|select|ask|number>_<eventId>[_<選項>]，或 gate_enter。
// 公開訊息上的按鈕，任何人都能按，所以沒有 owner 驗證。
import { MessageFlags } from "discord.js";
import type { Client, Interaction } from "discord.js";

import { isTownLive } from "../../features/town/access";
import * as gate from "../../features/town/gate/gateService";
import { choiceLabel, parseNumber, sceneDef } from "../../features/town/gate/gateRules";
import { GATE_PREFIX, buildEvent, buildNumberModal } from "../../features/town/gate/gateView";
import { openPanel } from "../../features/town/openPanel";
import { hasPlayed } from "../../features/town/playHistory";
import { currentZones, openTrip } from "../../features/town/sortie/sortieService";
import { buildPicker } from "../../features/town/sortie/sortieView";
import { errorContainer, notOpenContainer, relTime, v2, v2Ephemeral } from "../../features/town/uiCommon";
import { consume } from "../../utils/rateLimiter";
import { deferUpdateSafe } from "../../utils/safeAck";
import { errStack } from "../../utils/errorInfo";
import logger = require("../../utils/logger");

const closed = () => v2Ephemeral(errorContainer("這場已經結束了", "選擇時間到晚上 10 點為止。", "每週三、日晚上 8 點會有新的怪事。"));

async function enterTown(client: Client, interaction: Interaction) {
  if (!interaction.isButton()) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const actor = { userId: interaction.user.id, guildId: interaction.guildId as string, member: interaction.member };
  // 沒玩過的人直接從選地點開始，少看一頁
  const started = (await hasPlayed(client, actor.userId, actor.guildId)) || (await openTrip(client, actor));
  const view = started
    ? await openPanel(client, actor)
    : buildPicker(actor.userId, currentZones(actor.guildId));
  await interaction.editReply(v2(view));
}

async function handleGateEvent(client: Client, interaction: Interaction) {
  if (!interaction.isButton() && !interaction.isStringSelectMenu() && !interaction.isModalSubmit()) return;
  if (!interaction.customId.startsWith(GATE_PREFIX)) return;
  if (!isTownLive()) return interaction.reply(v2Ephemeral(notOpenContainer()));
  if (!consume(interaction.user.id, "btn:gate", { windowMs: 700, max: 1 }).allowed) {
    return interaction.reply({ content: "⏳ 點太快了，等一下再按。", flags: MessageFlags.Ephemeral });
  }

  const [action, eventId, option] = interaction.customId.slice(GATE_PREFIX.length).split("_");
  try {
    if (action === "enter") return await enterTown(client, interaction);

    if (action === "ask" && interaction.isButton()) {
      const doc = await gate.find(client, eventId);
      return doc?.status === "open" ? await interaction.showModal(buildNumberModal(doc)) : await interaction.reply(closed());
    }

    if (!(await deferUpdateSafe(interaction))) return;
    let value: number | null = Number(interaction.isStringSelectMenu() ? interaction.values[0] : option);
    if (interaction.isModalSubmit()) {
      const doc = await gate.find(client, eventId);
      if (!doc) return await interaction.followUp(closed());
      const raw = interaction.fields.getTextInputValue("number_value");
      value = parseNumber(doc.scene, raw);
      if (value === null) {
        const { min, max } = sceneDef(doc.scene).range!;
        return await interaction.followUp(
          v2Ephemeral(errorContainer("這個數字不能用", `你填了「${raw}」，要填 ${min} 到 ${max} 的整數。`, "再按一次「寫下數字」。")),
        );
      }
    }

    const result = await gate.choose(client, eventId, interaction.user.id, value);
    if (!result) return await interaction.followUp(closed());
    const { doc, first } = result;
    // 數字題每次都重畫，選單上才不會留著剛選的號碼
    if (first || interaction.isStringSelectMenu()) await interaction.editReply(v2(buildEvent(doc)));
    await interaction.followUp({
      content: `${first ? "✅ 你選了" : "🔁 改成"} **${choiceLabel(doc.scene, value)}**，${relTime(doc.closes_at.getTime())} 公布結果，之前都能改。`,
      flags: MessageFlags.Ephemeral,
    });
  } catch (error) {
    logger.error(`handleGateEvent ${action}:\n${error}\n${errStack(error)}`);
    const view = v2Ephemeral(errorContainer("操作失敗", "剛剛那一步出錯了。", "再按一次看看。"));
    await (interaction.deferred || interaction.replied ? interaction.followUp(view) : interaction.reply(view)).catch(() => {});
  }
}

handleGateEvent.customIdPrefixes = [GATE_PREFIX];

export = handleGateEvent;
