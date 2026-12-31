// 職業頁。只有自己看得到。
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  StringSelectMenuBuilder,
} from "discord.js";
import type { GearKey, TownProfileDoc } from "../../../types/db";
import { TOWN_COLOR, text, divider } from "../uiCommon";
import { currentWeek } from "../roles";
import { fieldLabel } from "../sortie/labels";
import { availableTalents, cfg, jobState, levelFromXp, talentById, JOBS, JOB_KEYS } from "./jobRules";
import { gearLabel, gearLine, GEAR } from "./gearLabels";
import type { CraftPlan } from "./jobService";

export const JOB_PREFIX = "townjob_";
export const jobId = (ownerId: string, action: string) => `${JOB_PREFIX}${ownerId}_${action}`;

const bar = (into: number, need: number) => {
  const filled = need ? Math.floor((into / need) * 10) : 10;
  return "▰".repeat(filled) + "▱".repeat(10 - filled);
};

const select = (customId: string, placeholder: string, options: { value: string; label: string; emoji?: string; description?: string }[]) =>
  new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder().setCustomId(customId).setPlaceholder(placeholder).addOptions(options),
  );

function craftText(plan: CraftPlan): string {
  const needs = plan.materials
    .map((m) => `${m.have >= m.need ? "✅" : "❌"} ${fieldLabel(m.field)} ${m.have}/${m.need}`)
    .join("　");
  const outputs = plan.outputs.map((o) => `${gearLabel(o.gear)} ×${o.qty}`).join(" 或 ");
  return `**${outputs}**（今天 ${plan.used}/${plan.limit} 次）\n${needs}`;
}

export function buildJobView(
  ownerId: string,
  profile: TownProfileDoc,
  {
    plan,
    nextZones,
    switchFee,
    notice,
  }: { plan: CraftPlan | null; nextZones: string | null; switchFee: number; notice?: string },
): ContainerBuilder {
  const state = jobState(profile);
  const container = new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(text(`## 🧰 職業${notice ? `\n${notice}` : ""}`));
  const others = JOB_KEYS.filter((k) => k !== state.job).map((k) => {
    const level = profile.jobs?.[k] ? `（Lv.${levelFromXp(profile.jobs[k]!.xp).level}）` : "";
    return { value: k, label: `${JOBS[k].name}${level}`, emoji: JOBS[k].emoji, description: JOBS[k].can.slice(0, 100) };
  });

  if (!state.job) {
    container
      .addTextDisplayComponents(text("每種職業有別人拿不到的東西。第一次選免費，之後每週一可以免費換。"))
      .addActionRowComponents(select(jobId(ownerId, "pick"), "選一個職業", others));
  } else {
    const job = JOBS[state.job];
    const record = profile.jobs?.[state.job];
    const { level, into, need } = levelFromXp(record?.xp ?? 0);
    const earned = profile.job_xp_week === currentWeek() ? profile.job_xp_earned || 0 : 0;
    const lines = [
      `${job.emoji} **${job.name}　Lv.${level}**`,
      need ? `${bar(into, need)} ${into}/${need}` : `${bar(1, 0)} 已滿級`,
      `-# ${job.can}`,
      `-# 本週經驗 ${earned}/${cfg().weeklyXpCap}。出勤、遠征、幫別人做東西都會加。`,
    ];
    for (const id of state.talents) {
      const talent = talentById(id);
      if (talent) lines.push(`🔹 **${talent.name}**：${talent.desc}`);
    }
    container.addTextDisplayComponents(text(lines.join("\n")));

    const choices = availableTalents(state.job, state.level, state.talents);
    if (choices.length) {
      container.addActionRowComponents(
        select(
          jobId(ownerId, "talent"),
          "有天賦可以選（選了不能改）",
          choices.map((c) => ({ value: c.id, label: c.name, description: c.desc.slice(0, 100) })),
        ),
      );
    }
    if (plan) {
      container
        .addSeparatorComponents(divider())
        .addTextDisplayComponents(text(craftText(plan)))
        .addActionRowComponents(
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            plan.outputs.map((o) =>
              new ButtonBuilder()
                .setCustomId(jobId(ownerId, `craft_${o.gear}`))
                .setLabel(plan.outputs.length > 1 ? `做${GEAR[o.gear].name}` : plan.kind === "bento" ? "做便當" : "做工具")
                .setStyle(ButtonStyle.Success)
                .setDisabled(plan.used >= plan.limit || plan.materials.some((m) => m.have < m.need)),
            ),
          ),
        );
    }
    if (nextZones) container.addSeparatorComponents(divider()).addTextDisplayComponents(text(nextZones));
    container
      .addSeparatorComponents(divider())
      .addTextDisplayComponents(
        text(`🎒 ${gearLine((profile.gear || {}) as Partial<Record<GearKey, number>>)}\n-# ${switchFee ? `現在換職業要 ${switchFee.toLocaleString()}，週一免費。` : "今天換職業免費。"}各職業的等級分開保留。`),
      )
      .addActionRowComponents(select(jobId(ownerId, "pick"), "換職業", others));
  }
  return container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`town_${ownerId}_home`).setLabel("回鎮上").setStyle(ButtonStyle.Secondary),
    ),
  );
}
